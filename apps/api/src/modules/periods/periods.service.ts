import { cutoffDates, type PeriodInput, type PeriodUpdateInput } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { assertUnused, badRequest, conflict } from '../../core/http/index.js';
import type { Db, Transaction } from '../../infrastructure/database/prisma.js';
import type { LockedPeriod } from '../../shared/period-status.js';
import { isoDate, toDate } from '../../shared/format.js';
import { assertDeletable, assertEditable, assertTransition, lockBlockers } from './periods.lifecycle.js';
import type { PeriodsRepository } from './periods.repository.js';

// Payroll periods (cut-offs). Locked freezes the inputs (DTR, leave, expenses, adjustments) so
// payroll and billing can be computed; Finalized is permanent. Status rules: periods.lifecycle.ts.

export interface Actor extends AuditActor {
  user: { id: number };
}

export interface PeriodsServiceDeps {
  db: Db;
  repo: PeriodsRepository;
  transaction: Transaction;
  /** Locks the period row for the rest of the transaction (status changes wait for writers). */
  lockRow: (tx: Prisma.TransactionClient, id: number, mode: 'update') => Promise<LockedPeriod>;
  /** Rechecks shifts' day types against the holiday calendar. */
  recalculateEntries: (tx: Prisma.TransactionClient, where: { periodId: number }) => Promise<{ changed: number }>;
  /** Queues payslip generation for a final run. */
  queuePayslips: (runId: number) => Promise<unknown>;
  onQueueError: (err: unknown) => void;
}

const ENTITY = 'payroll_period';

export function createPeriodsService(deps: PeriodsServiceDeps) {
  const { db, repo, transaction, lockRow } = deps;

  /** What still blocks or follows each step, for the period checklist and the lock check. */
  async function checklist(periodId: number, tx: Db = db) {
    const { dtr, pendingImports, expenses, pendingLeave, run, statements, payslipsStored } = await repo.checklistCounts(tx, periodId);
    const count = <T extends { _count: number; status: string }>(groups: T[], value: string) => groups.find((g) => g.status === value)?._count ?? 0;
    // DTR counts are employees, as on the DTR review page: pending = any shift still to review,
    // approved = fully reviewed with at least one approved shift, rejected = any rejected shift.
    const employeesWith = (status: string) => new Set(dtr.filter((g) => g.status === status).map((g) => g.employeeId));
    const dtrPending = employeesWith('PENDING');
    const dtrApproved = [...employeesWith('APPROVED')].filter((id) => !dtrPending.has(id));
    return {
      dtr: { pending: dtrPending.size, approved: dtrApproved.length, rejected: employeesWith('REJECTED').size },
      uncommittedImports: pendingImports,
      expenses: { filed: count(expenses, 'FILED'), approved: count(expenses, 'APPROVED'), paid: count(expenses, 'PAID') },
      pendingLeave,
      payroll: run ? { runId: run.id, status: run.status, computedAt: run.computedAt, lines: run._count.lines, payslipsStored } : null,
      statements: { draft: count(statements, 'DRAFT'), issued: count(statements, 'ISSUED') },
    };
  }

  return {
    checklist: (periodId: number) => checklist(periodId),

    async list() {
      const periods = await repo.listWithCommittedImports(db);
      return periods.map((p) => ({
        id: p.id,
        code: p.code,
        half: p.half,
        startDate: isoDate(p.startDate),
        endDate: isoDate(p.endDate),
        payDate: isoDate(p.payDate),
        status: p.status,
        lockedAt: p.lockedAt,
        finalizedAt: p.finalizedAt,
        committedImports: p._count.dtrImports,
      }));
    },

    async create(actor: Actor, input: PeriodInput) {
      const { code, startDate, endDate } = cutoffDates(input.month, input.half);
      if (input.payDate < startDate) throw badRequest('The pay date cannot be before the cut-off starts');
      const period = await transaction(async (tx) => {
        if (await repo.findByCode(tx, code)) throw conflict(`Period ${code} already exists`);
        const created = await repo.create(tx, {
          code,
          half: input.half,
          startDate: toDate(startDate)!,
          endDate: toDate(endDate)!,
          payDate: toDate(input.payDate)!,
        });
        await audit(tx, actor, { action: 'period.create', entity: ENTITY, entityId: created.id, after: created });
        return created;
      });
      return { id: period.id, code: period.code };
    },

    /** Moves the pay date of a period that isn't finalized. A draft payroll must then be recomputed: rates are taken on the pay date. */
    async updatePayDate(actor: Actor, id: number, input: PeriodUpdateInput) {
      return transaction(async (tx) => {
        assertEditable(await lockRow(tx, id, 'update'));
        const before = await repo.find(tx, id);
        if (input.payDate < isoDate(before.startDate)!) {
          throw badRequest('The pay date cannot be before the cut-off starts', [{ path: 'payDate', message: 'Before the cut-off starts' }]);
        }
        const updated = await repo.setPayDate(tx, id, toDate(input.payDate)!);
        await audit(tx, actor, { action: 'period.update', entity: ENTITY, entityId: id, before: { payDate: isoDate(before.payDate) }, after: input });
        return { id: updated.id, code: updated.code, recompute: (await repo.countDraftRuns(tx, id)) > 0 };
      });
    },

    /** Removes an open period created by mistake, with any discarded DTR uploads. One with DTR, expenses or payroll is kept. */
    async remove(actor: Actor, id: number) {
      return transaction(async (tx) => {
        const period = await lockRow(tx, id, 'update');
        assertDeletable(period);
        const { _count: c, ...before } = await repo.usage(tx, id);
        assertUnused(
          `Period ${period.code}`,
          {
            'DTR uploads': c.dtrImports + c.dtrEntries,
            'attendance flags': c.attendance,
            expenses: c.expenses,
            'payroll adjustments': c.adjustments + c.sourceOf,
            'a payroll run': c.runs,
            'billing statements': c.statements,
          },
          'Remove them first if the period was created by mistake.',
        );
        const { discardedImports } = await repo.delete(tx, id);
        await audit(tx, actor, { action: 'period.delete', entity: ENTITY, entityId: id, before: { ...before, discardedImportsRemoved: discardedImports } });
        return { id };
      });
    },

    /**
     * Open → Locked: freezes the inputs. Everything waiting for a decision must be decided first.
     * Shifts' day types are rechecked against the holiday calendar, so a holiday added after the
     * DTR was entered is paid as one.
     */
    async lock(actor: Actor, id: number) {
      return transaction(
        async (tx) => {
          const period = await lockRow(tx, id, 'update');
          const to = assertTransition(period, 'lock');
          const blockers = lockBlockers(await checklist(id, tx));
          if (blockers.length) throw conflict(`Period ${period.code} can't be locked yet: ${blockers.join('; ')}.`);
          const { changed } = await deps.recalculateEntries(tx, { periodId: id });
          await repo.setStatus(tx, id, to, actor.user.id);
          await audit(tx, actor, { action: 'period.lock', entity: ENTITY, entityId: id, before: { status: period.status }, after: { status: to, recalculated: changed } });
          return { status: to, recalculated: changed };
        },
        { timeout: 120_000 },
      );
    },

    /**
     * Locked → Open, to correct inputs. The draft payroll run and draft billing statements are
     * removed because they no longer match; issued statements must be voided first.
     */
    async reopen(actor: Actor, id: number) {
      return transaction(async (tx) => {
        const period = await lockRow(tx, id, 'update');
        const to = assertTransition(period, 'reopen');
        const issued = await repo.countIssuedStatements(tx, id);
        if (issued) throw conflict(`${issued} billing statements of ${period.code} are issued. Void them before reopening.`);
        const removed = await repo.discardDrafts(tx, id);
        await repo.setStatus(tx, id, to, null);
        await audit(tx, actor, {
          action: 'period.reopen',
          entity: ENTITY,
          entityId: id,
          before: { status: period.status },
          after: { status: to, draftRunsRemoved: removed.runs, draftStatementsRemoved: removed.statements },
        });
        return { status: to };
      });
    },

    /**
     * Locked → Finalized: the payroll run becomes final, reimbursements are marked paid, and the
     * worker generates payslips. `payslipsQueued: false` tells the caller to retry generation.
     */
    async finalize(actor: Actor, id: number) {
      const { runId, to } = await transaction(async (tx) => {
        const period = await lockRow(tx, id, 'update');
        const to = assertTransition(period, 'finalize');
        const run = await repo.latestDraftRun(tx, id);
        if (!run) throw conflict(`Compute the payroll of ${period.code} before finalizing it`);
        const { expensesPaid } = await repo.finalizeRun(tx, id, run.id);
        await repo.setStatus(tx, id, to, actor.user.id);
        await audit(tx, actor, { action: 'period.finalize', entity: ENTITY, entityId: id, before: { status: period.status }, after: { status: to, runId: run.id, expensesPaid } });
        return { runId: run.id, to };
      });
      // After the commit, so the worker sees the final run.
      const payslipsQueued = await deps.queuePayslips(runId).then(
        () => true,
        (err) => {
          deps.onQueueError(err);
          return false;
        },
      );
      return { status: to, runId, payslipsQueued };
    },
  };
}

export type PeriodsService = ReturnType<typeof createPeriodsService>;
