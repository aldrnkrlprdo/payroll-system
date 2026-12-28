import { AdjustmentInput } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { container } from '../../container.js';
import { audit } from '../../core/audit/audit.js';
import { requireAnyPermission, requirePermission } from '../../core/auth/index.js';
import { isoDate, money } from '../../shared/format.js';
import { badRequest, idParam, notFound } from '../../core/http/index.js';
import { assertPeriodStatus } from '../../shared/period-status.js';
import { fullName } from '../employees/employees.service.js';
import { billingRatesOf } from '../billing/billing.rates.js';
import { computePayrollRun, type LineDetails } from './payroll.compute.js';
import { sssPartsOf } from './payroll.sss.js';

const Id = z.coerce.number().int().positive();

/** Money columns of a payroll line, summed into run totals. */
export const LINE_AMOUNTS = [
  'basicPay',
  'silIncentive',
  'nightDiffPay',
  'overtimePay',
  'restDayPay',
  'holidayPay',
  'allowance',
  'grossPay',
  'sssEe',
  'sssEr',
  'sssEc',
  'philhealthEe',
  'philhealthEr',
  'pagibigEe',
  'pagibigEr',
  'withholdingTax',
  'otherDeductions',
  'loanTotal',
  'totalDeductions',
  'reimbursements',
  'adjustments',
  'netPay',
] as const;
type Amount = (typeof LINE_AMOUNTS)[number];

const lineInclude = {
  employee: { select: { employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true, position: { select: { name: true } } } },
  detachment: { select: { name: true, client: { select: { code: true } } } },
} satisfies Prisma.PayrollLineInclude;
type LineRow = Prisma.PayrollLineGetPayload<{ include: typeof lineInclude }>;

export function serializeLine(l: LineRow) {
  const details = l.details as unknown as LineDetails;
  return {
    id: l.id,
    employeeId: l.employeeId,
    employeeNo: l.employee.employeeNo,
    employeeName: fullName(l.employee),
    position: l.employee.position.name,
    detachment: l.detachment ? l.detachment.name : null,
    client: l.detachment?.client.code ?? null,
    dailyRate: money(l.dailyRate),
    minimumWageEarner: l.minimumWageEarner,
    /** Paid on days a month (e.g. 26) as head office staff, not DTR; null otherwise. */
    daysPerMonth: details.daysPerMonth ?? null,
    /** One of the officers in Settings → Payroll: no DTR, fixed days. */
    officer: details.officer ?? false,
    /** Days paid this cut-off without DTR (fixed days or days a month); null when paid by DTR. */
    fixedPayDays: details.fixedPayDays ?? null,
    leavePay: details.leavePay ?? '0.00',
    ...(Object.fromEntries(LINE_AMOUNTS.map((k) => [k, money(l[k])])) as Record<Amount, string>),
  };
}

function totals(lines: readonly LineRow[]): Record<Amount | 'leavePay', string> {
  const sum = (get: (l: LineRow) => string | number) =>
    (lines.reduce((n, l) => n + Math.round(Number(get(l)) * 100), 0) / 100).toFixed(2);
  return {
    ...(Object.fromEntries(LINE_AMOUNTS.map((k) => [k, sum((l) => l[k].toString())])) as Record<Amount, string>),
    leavePay: sum((l) => (l.details as unknown as LineDetails).leavePay ?? '0'),
  };
}

export async function loadRun(runId: number) {
  const run = await prisma.payrollRun.findUnique({
    where: { id: runId },
    include: { period: true, lines: { include: lineInclude, orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }] } },
  });
  if (!run) throw notFound('Payroll run');
  return run;
}

export const payrollRoutes: FastifyPluginAsync = async (app) => {
  const canView = requireAnyPermission('payroll.compute', 'periods.lockFinalize', 'reports.read');
  const canCompute = requirePermission('payroll.compute');

  /** The period's current run (final, else the latest draft), with totals. */
  app.get('/payroll/runs', { preHandler: canView }, async (req) => {
    const { periodId } = z.object({ periodId: Id }).parse(req.query);
    const latest = await prisma.payrollRun.findFirst({ where: { periodId }, orderBy: [{ status: 'desc' }, { computedAt: 'desc' }] });
    if (!latest) return null;
    const run = await loadRun(latest.id);
    const user = await prisma.user.findUnique({ where: { id: run.computedBy }, select: { fullName: true } });
    const payslips = await prisma.payslip.count({ where: { line: { runId: run.id } } });
    return {
      id: run.id,
      status: run.status,
      computedAt: run.computedAt,
      computedBy: user?.fullName ?? null,
      warnings: run.notes ? run.notes.split('\n') : [],
      period: { id: run.period.id, code: run.period.code, status: run.period.status, payDate: isoDate(run.period.payDate) },
      lineCount: run.lines.length,
      payslipsGenerated: payslips,
      totals: totals(run.lines),
      lines: run.lines.map(serializeLine),
    };
  });

  /** Computes (or recomputes) the payroll of a locked period, replacing its draft run. */
  app.post('/payroll/runs', { preHandler: canCompute }, async (req, reply) => {
    const { periodId } = z.object({ periodId: z.number().int().positive() }).parse(req.body);
    const result = await prisma.$transaction(
      async (tx) => {
        await assertPeriodStatus(tx, periodId, ['LOCKED'], 'Payroll can be computed');
        const removed = await tx.payrollRun.deleteMany({ where: { periodId, status: 'DRAFT' } });
        const r = await computePayrollRun(tx, periodId, req.user!.id);
        await audit(tx, req, { action: 'payrollRun.compute', entity: 'payroll_run', entityId: r.runId, after: { periodId, lines: r.lines, replacedDrafts: removed.count, warnings: r.warnings } });
        return r;
      },
      { timeout: 180_000 },
    );
    return reply.status(201).send(result);
  });

  /** One line in full: hours and pay per category, contributions, loans, and the rates used. */
  app.get('/payroll/lines/:id', { preHandler: canView }, async (req) => {
    const id = idParam(req.params);
    const line = await prisma.payrollLine.findUnique({
      where: { id },
      include: { ...lineInclude, run: { include: { period: true } }, expenses: { select: { id: true, category: true, description: true, amount: true } } },
    });
    if (!line) throw notFound('Payroll line');
    const [adjustments, loans, billingRates, sss, ytd] = await Promise.all([
      prisma.payrollAdjustment.findMany({ where: { periodId: line.run.periodId, employeeId: line.employeeId } }),
      container.payslips.loanDeductionsByLine({ id }),
      billingRatesOf(prisma, line.run.periodId, line.employeeId),
      sssPartsOf([line]),
      container.payslips.yearToDate([line]),
    ]);
    return {
      ...serializeLine(line),
      runId: line.runId,
      runStatus: line.run.status,
      period: { id: line.run.period.id, code: line.run.period.code, startDate: isoDate(line.run.period.startDate), endDate: isoDate(line.run.period.endDate), payDate: isoDate(line.run.period.payDate) },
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
  });

  // ─── Adjustments ──────────────────────────────────────────────────────────

  app.get('/payroll/adjustments', { preHandler: canView }, async (req) => {
    const { periodId } = z.object({ periodId: Id }).parse(req.query);
    const rows = await prisma.payrollAdjustment.findMany({
      where: { periodId },
      include: { employee: { select: { employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true } }, sourcePeriod: { select: { code: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((a) => ({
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
  });

  app.post('/payroll/adjustments', { preHandler: canCompute }, async (req, reply) => {
    const input = AdjustmentInput.parse(req.body);
    if (input.sourcePeriodId === input.periodId) throw badRequest('The corrected period must be an earlier one');
    const created = await prisma.$transaction(async (tx) => {
      await assertPeriodStatus(tx, input.periodId, ['OPEN', 'LOCKED'], 'Adjustments can be added');
      if (!(await tx.employee.findUnique({ where: { id: input.employeeId } }))) throw notFound('Employee');
      const row = await tx.payrollAdjustment.create({
        data: { ...input, sourcePeriodId: input.sourcePeriodId ?? null, createdBy: req.user!.id },
      });
      await audit(tx, req, { action: 'payrollAdjustment.create', entity: 'payroll_adjustment', entityId: row.id, after: row });
      return row;
    });
    return reply.status(201).send({ id: created.id });
  });

  app.put('/payroll/adjustments/:id', { preHandler: canCompute }, async (req) => {
    const id = idParam(req.params);
    const input = AdjustmentInput.parse(req.body);
    if (input.sourcePeriodId === input.periodId) throw badRequest('The corrected period must be an earlier one');
    return prisma.$transaction(async (tx) => {
      const before = await tx.payrollAdjustment.findUnique({ where: { id } });
      if (!before) throw notFound('Adjustment');
      await assertPeriodStatus(tx, before.periodId, ['OPEN', 'LOCKED'], 'Adjustments can be changed');
      if (input.periodId !== before.periodId) await assertPeriodStatus(tx, input.periodId, ['OPEN', 'LOCKED'], 'Adjustments can be added');
      if (!(await tx.employee.findUnique({ where: { id: input.employeeId } }))) throw notFound('Employee');
      const row = await tx.payrollAdjustment.update({ where: { id }, data: { ...input, sourcePeriodId: input.sourcePeriodId ?? null } });
      await audit(tx, req, { action: 'payrollAdjustment.update', entity: 'payroll_adjustment', entityId: id, before, after: row });
      return { id };
    });
  });

  app.delete('/payroll/adjustments/:id', { preHandler: canCompute }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await tx.payrollAdjustment.findUnique({ where: { id } });
      if (!before) throw notFound('Adjustment');
      await assertPeriodStatus(tx, before.periodId, ['OPEN', 'LOCKED'], 'Adjustments can be removed');
      await tx.payrollAdjustment.delete({ where: { id } });
      await audit(tx, req, { action: 'payrollAdjustment.delete', entity: 'payroll_adjustment', entityId: id, before });
      return { id };
    });
  });
};
