import { AdjustmentInput } from '@payroll/shared';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { badRequest, notFound } from '../../core/http/index.js';
import type { Db, Transaction } from '../../infrastructure/database/prisma.js';
import { isoDate, money } from '../../shared/format.js';
import { assertPeriodStatus } from '../../shared/period-status.js';
import { billingRatesOf } from '../billing/billing.rates.js';
import { fullName } from '../employees/employees.service.js';
import type { PayslipsService } from '../payslips/payslips.service.js';
import type { computePayrollRun, LineDetails } from './payroll.compute.js';
import type { PayrollRepository } from './payroll.repository.js';
import { serializeLine, totals } from './payroll.serialize.js';
import type { sssPartsOf } from './payroll.sss.js';

interface Deps {
  db: Db;
  repo: PayrollRepository;
  transaction: Transaction;
  compute: typeof computePayrollRun;
  sssPartsOf: typeof sssPartsOf;
  payslips: Pick<PayslipsService, 'loanDeductionsByLine' | 'yearToDate'>;
}

type Adjustment = ReturnType<typeof AdjustmentInput.parse>;
type Actor = AuditActor & { user: { id: number } };

export function createPayrollService({ db, repo, transaction, compute, sssPartsOf, payslips }: Deps) {
  async function loadRun(runId: number) {
    const run = await repo.runWithLines(db, runId);
    if (!run) throw notFound('Payroll run');
    return run;
  }

  /** The corrected period must be an earlier one; an adjustment can't correct its own period. */
  function assertSource(input: Adjustment) {
    if (input.sourcePeriodId === input.periodId) throw badRequest('The corrected period must be an earlier one');
  }

  return {
    loadRun,

    /** The period's current run (final, else the latest draft), with totals; null before payroll is computed. */
    async currentRun(periodId: number) {
      const latest = await repo.currentRun(db, periodId);
      if (!latest) return null;
      const run = await loadRun(latest.id);
      const [computedBy, payslipsGenerated] = await Promise.all([repo.userName(db, run.computedBy), repo.storedPayslips(db, run.id)]);
      return {
        id: run.id,
        status: run.status,
        computedAt: run.computedAt,
        computedBy,
        warnings: run.notes ? run.notes.split('\n') : [],
        period: { id: run.period.id, code: run.period.code, status: run.period.status, payDate: isoDate(run.period.payDate) },
        lineCount: run.lines.length,
        payslipsGenerated,
        totals: totals(run.lines),
        lines: run.lines.map(serializeLine),
      };
    },

    /** Computes (or recomputes) the payroll of a locked period, replacing its draft run. */
    compute: (actor: Actor, periodId: number) =>
      transaction(
        async (tx) => {
          await assertPeriodStatus(tx, periodId, ['LOCKED'], 'Payroll can be computed');
          const replacedDrafts = await repo.deleteDrafts(tx, periodId);
          const r = await compute(tx, periodId, actor.user.id);
          await audit(tx, actor, { action: 'payrollRun.compute', entity: 'payroll_run', entityId: r.runId, after: { periodId, lines: r.lines, replacedDrafts, warnings: r.warnings } });
          return r;
        },
        { timeout: 180_000 },
      ),

    /** One line in full: hours and pay per category, contributions, loans, and the rates used. */
    async line(id: number) {
      const line = await repo.line(db, id);
      if (!line) throw notFound('Payroll line');
      const [adjustments, loans, billingRates, sss, ytd] = await Promise.all([
        repo.adjustmentsOf(db, line.run.periodId, line.employeeId),
        payslips.loanDeductionsByLine({ id }),
        billingRatesOf(db, line.run.periodId, line.employeeId),
        sssPartsOf([line]),
        payslips.yearToDate([line]),
      ]);
      const p = line.run.period;
      return {
        ...serializeLine(line),
        runId: line.runId,
        runStatus: line.run.status,
        period: { id: p.id, code: p.code, startDate: isoDate(p.startDate), endDate: isoDate(p.endDate), payDate: isoDate(p.payDate) },
        hourlyRate: line.hourlyRate.toFixed(4),
        taxStatus: line.taxStatus,
        sssMsc: money(line.sssMsc),
        details: line.details as unknown as LineDetails,
        loans: loans.get(id) ?? [],
        /** SSS by part (regular, MPF, EC); null when the line could not be split. */
        sss: sss.get(id) ?? null,
        /** Year to date as the payslip prints it: this line and the finalized payrolls of earlier cut-offs paid in the same year. */
        ytd: ytd.get(id)!,
        /** What the client was billed per hour of each category for this guard in the period. */
        billingRates,
        expenses: line.expenses.map((e) => ({ ...e, amount: money(e.amount) })),
        adjustmentItems: adjustments.map((a) => ({ id: a.id, description: a.description, amount: money(a.amount) })),
      };
    },

    // ─── Adjustments ────────────────────────────────────────────────────────

    async adjustments(periodId: number) {
      return (await repo.adjustments(db, periodId)).map((a) => ({
        id: a.id,
        employeeId: a.employeeId,
        employeeNo: a.employee.employeeNo,
        employeeName: fullName(a.employee),
        description: a.description,
        amount: money(a.amount),
        sourcePeriodId: a.sourcePeriodId,
        sourcePeriod: a.sourcePeriod?.code ?? null,
        createdAt: a.createdAt,
      }));
    },

    async addAdjustment(actor: Actor, input: Adjustment) {
      assertSource(input);
      return transaction(async (tx) => {
        await assertPeriodStatus(tx, input.periodId, ['OPEN', 'LOCKED'], 'Adjustments can be added');
        if (!(await repo.employeeExists(tx, input.employeeId))) throw notFound('Employee');
        const row = await repo.createAdjustment(tx, { ...input, sourcePeriodId: input.sourcePeriodId ?? null, createdBy: actor.user.id });
        await audit(tx, actor, { action: 'payrollAdjustment.create', entity: 'payroll_adjustment', entityId: row.id, after: row });
        return { id: row.id };
      });
    },

    async updateAdjustment(actor: AuditActor, id: number, input: Adjustment) {
      assertSource(input);
      return transaction(async (tx) => {
        const before = await repo.adjustment(tx, id);
        if (!before) throw notFound('Adjustment');
        await assertPeriodStatus(tx, before.periodId, ['OPEN', 'LOCKED'], 'Adjustments can be changed');
        if (input.periodId !== before.periodId) await assertPeriodStatus(tx, input.periodId, ['OPEN', 'LOCKED'], 'Adjustments can be added');
        if (!(await repo.employeeExists(tx, input.employeeId))) throw notFound('Employee');
        const row = await repo.updateAdjustment(tx, id, { ...input, sourcePeriodId: input.sourcePeriodId ?? null });
        await audit(tx, actor, { action: 'payrollAdjustment.update', entity: 'payroll_adjustment', entityId: id, before, after: row });
        return { id };
      });
    },

    removeAdjustment: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const before = await repo.adjustment(tx, id);
        if (!before) throw notFound('Adjustment');
        await assertPeriodStatus(tx, before.periodId, ['OPEN', 'LOCKED'], 'Adjustments can be removed');
        await repo.deleteAdjustment(tx, id);
        await audit(tx, actor, { action: 'payrollAdjustment.delete', entity: 'payroll_adjustment', entityId: id, before });
        return { id };
      }),
  };
}

export type PayrollService = ReturnType<typeof createPayrollService>;
