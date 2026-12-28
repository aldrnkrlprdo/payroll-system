import { dec } from '@payroll/payroll-engine';
import { StatementUpdateInput, type IssueInput, type StatementAddOn, type StatementStatus } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { badRequest, conflict, notFound } from '../../core/http/index.js';
import type { Db, Transaction } from '../../infrastructure/database/prisma.js';
import { isoDate, toDate } from '../../shared/format.js';
import { assertPeriodStatus } from '../../shared/period-status.js';
import type { getSettings } from '../../shared/settings.js';
import { afterManualConfirmed, confirmedHours } from './billing.calc.js';
import { buildStatementWorkbook } from './billing.excel.js';
import { payrollRatesByEmployee } from './billing.rates.js';
import type { BillingRepository } from './billing.repository.js';
import { guardsOf, serializeStatement, statementExport } from './billing.serialize.js';
import { generateStatements, nextStatementNo, recalcStatement } from './billing.statements.js';

interface Deps {
  db: Db;
  repo: BillingRepository;
  transaction: Transaction;
  getSettings: typeof getSettings;
}

type Update = ReturnType<typeof StatementUpdateInput.parse>;
const addDays = (iso: string, n: number) => isoDate(new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000))!;

export function createBillingService({ db, repo, transaction, getSettings }: Deps) {
  async function withLines(id: number) {
    const st = await repo.withLines(db, id);
    if (!st) throw notFound('Billing statement');
    return st;
  }

  async function draft(tx: Db, id: number) {
    const st = await repo.find(tx, id);
    if (!st) throw notFound('Billing statement');
    if (st.status !== 'DRAFT') throw conflict(`This statement is ${st.status.toLowerCase()} and can no longer change`);
    return st;
  }

  return {
    list: async (filter: { periodId?: number; clientId?: number; status?: StatementStatus }) => (await repo.list(db, filter)).map(serializeStatement),

    async get(id: number) {
      const st = await withLines(id);
      const payrollRates = await payrollRatesByEmployee(db, st.periodId, [...new Set(st.lines.map((l) => l.employeeId))]);
      return { ...serializeStatement(st), guards: guardsOf(st, payrollRates) };
    },

    /** Drafts statements from the approved DTR of a locked (or finalized) period. */
    generate: (actor: AuditActor, periodId: number) =>
      transaction(
        async (tx) => {
          await assertPeriodStatus(tx, periodId, ['LOCKED', 'FINALIZED'], 'Billing statements can be generated');
          const r = await generateStatements(tx, periodId);
          await audit(tx, actor, { action: 'billing.generate', entity: 'payroll_period', entityId: periodId, after: r });
          return r;
        },
        { timeout: 120_000 },
      ),

    /** Edits a draft: apply the client's confirmation factor, correct confirmed hours, or set an adjustment. */
    update: (actor: AuditActor, id: number, input: Update) =>
      transaction(async (tx) => {
        await draft(tx, id);
        if (input.confirmedFactor !== undefined) {
          const factor = dec(input.confirmedFactor);
          for (const l of await repo.lines(tx, id)) await repo.setConfirmed(tx, l.id, confirmedHours(dec(l.renderedHours.toString()), factor).toFixed(2));
        }
        for (const l of input.lines ?? []) {
          if (!(await repo.setConfirmedOn(tx, id, l.id, l.confirmedHours))) throw badRequest(`Line ${l.id} is not on this statement`);
        }
        if (input.confirmedFactor !== undefined || input.lines?.length) {
          // Hand-set confirmed hours replace what a confirmed-hours add-on set, so the statement no longer lists it.
          const st = await repo.addOnsOf(tx, id);
          const addOns = afterManualConfirmed((st.addOns ?? []) as unknown as StatementAddOn[]);
          await repo.update(tx, id, { addOns: addOns as unknown as Prisma.InputJsonValue });
        }
        if (input.adjustments !== undefined) await repo.update(tx, id, { adjustments: input.adjustments });
        await recalcStatement(tx, id);
        await audit(tx, actor, { action: 'billing.update', entity: 'billing_statement', entityId: id, after: input });
        return { id };
      }),

    /** Issues a draft: numbers it, dates it, and starts its payment terms. Issued statements don't change. */
    issue: (actor: AuditActor, id: number, { statementDate }: IssueInput) =>
      transaction(async (tx) => {
        const st = await draft(tx, id);
        const client = await repo.client(tx, st.clientId);
        const settings = await getSettings(tx);
        const statementNo = await nextStatementNo(tx, settings.billing.statementPrefix, Number(statementDate.slice(0, 4)));
        await repo.update(tx, id, {
          status: 'ISSUED',
          statementNo,
          statementDate: toDate(statementDate)!,
          dueDate: toDate(addDays(statementDate, client.paymentTermsDays))!,
          issuedAt: new Date(),
        });
        await audit(tx, actor, { action: 'billing.issue', entity: 'billing_statement', entityId: id, after: { statementNo, statementDate } });
        return { statementNo };
      }),

    /** Removes a draft, e.g. for a detachment that shouldn't be billed. Issued statements are voided instead. */
    remove: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const before = await draft(tx, id);
        await repo.delete(tx, id);
        await audit(tx, actor, { action: 'billing.delete', entity: 'billing_statement', entityId: id, before });
        return { id };
      }),

    /** Voids an issued statement that has no payments applied. The number stays used. */
    void: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const st = await repo.withAllocations(tx, id);
        if (!st) throw notFound('Billing statement');
        if (st.status !== 'ISSUED') throw conflict('Only an issued statement can be voided. Drafts can simply be regenerated.');
        if (st.allocations.length) throw conflict('Payments are applied to this statement. Remove them before voiding it.');
        await repo.update(tx, id, { status: 'VOID' });
        await audit(tx, actor, { action: 'billing.void', entity: 'billing_statement', entityId: id, before: { status: 'ISSUED' }, after: { status: 'VOID' } });
        return { status: 'VOID' as const };
      }),

    /** The client's Excel copy. */
    async excel(id: number) {
      const st = await withLines(id);
      const data = await buildStatementWorkbook(statementExport(st, await getSettings(db)));
      return { filename: `Billing ${st.statementNo ?? 'draft'} ${st.detachment?.name ?? st.client.code} ${st.period.code}.xlsx`, data };
    },
  };
}

export type BillingService = ReturnType<typeof createBillingService>;
