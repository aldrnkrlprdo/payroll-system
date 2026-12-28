import { dec } from '@payroll/payroll-engine';
import { IssueInput, StatementStatus, StatementUpdateInput, type BillingDeduction, type StatementAddOn } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { requireAnyPermission, requirePermission } from '../../core/auth/index.js';
import { isoDate, money, toDate } from '../../shared/format.js';
import { badRequest, conflict, idParam, notFound } from '../../core/http/index.js';
import { assertPeriodStatus } from '../../shared/period-status.js';
import { getSettings } from '../../shared/settings.js';
import { fullName } from '../employees/employees.service.js';
import { afterManualConfirmed, confirmedHours } from './billing.calc.js';
import { payrollRatesByEmployee, type RatesByCategory } from './billing.rates.js';
import { buildStatementWorkbook, type StatementExport } from './billing.excel.js';
import { generateStatements, nextStatementNo, recalcStatement } from './billing.service.js';

const Id = z.coerce.number().int().positive();
const ListQuery = z.object({ periodId: Id.optional(), clientId: Id.optional(), status: StatementStatus.optional() });
const addDays = (iso: string, n: number) => isoDate(new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000))!;
const cents = (v: { toString(): string }) => Math.round(Number(v.toString()) * 100);

const statementInclude = {
  client: { select: { id: true, code: true, name: true, paymentTermsDays: true } },
  detachment: { select: { id: true, name: true, buCode: true } },
  period: { select: { id: true, code: true, startDate: true, endDate: true, status: true } },
  allocations: { select: { amount: true } },
} satisfies Prisma.BillingStatementInclude;
type StatementRow = Prisma.BillingStatementGetPayload<{ include: typeof statementInclude }>;

export function serializeStatement(s: StatementRow) {
  const paid = s.allocations.reduce((n, a) => n + cents(a.amount), 0);
  return {
    id: s.id,
    statementNo: s.statementNo,
    status: s.status,
    client: s.client,
    detachment: s.detachment,
    period: { id: s.period.id, code: s.period.code, startDate: isoDate(s.period.startDate), endDate: isoDate(s.period.endDate), status: s.period.status },
    statementDate: isoDate(s.statementDate),
    dueDate: isoDate(s.dueDate),
    wagesTotal: money(s.wagesTotal),
    agencyFeeTotal: money(s.agencyFeeTotal),
    vatRate: s.vatRate.toFixed(4),
    vatAmount: money(s.vatAmount),
    adjustments: money(s.adjustments),
    deductions: s.deductions as Array<BillingDeduction & { amount: string }>,
    deductionsTotal: money(s.deductionsTotal),
    /** The add-on rates as applied; older statements have none. */
    addOns: (s.addOns ?? []) as unknown as StatementAddOn[],
    totalAmount: money(s.totalAmount),
    paid: (paid / 100).toFixed(2),
    balance: ((cents(s.totalAmount) - paid) / 100).toFixed(2),
    issuedAt: s.issuedAt,
  };
}

/** A statement with its lines in guard-name order. */
export const statementWithLines = {
  ...statementInclude,
  lines: {
    include: { employee: { select: { employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true } } },
    orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }, { category: 'asc' }],
  },
} satisfies Prisma.BillingStatementInclude;
type StatementWithLines = Prisma.BillingStatementGetPayload<{ include: typeof statementWithLines }>;

async function loadStatement(id: number) {
  const st = await prisma.billingStatement.findUnique({ where: { id }, include: statementWithLines });
  if (!st) throw notFound('Billing statement');
  return st;
}

/** The client's copy of a statement for the SSP Excel layout: no payroll rates. */
export function statementExport(st: StatementWithLines, settings: Pick<Awaited<ReturnType<typeof getSettings>>, 'company' | 'signatories'>): StatementExport {
  const s = serializeStatement(st);
  return {
    company: settings.company,
    statementNo: st.statementNo,
    status: st.status,
    chargedTo: [st.client.code, st.detachment?.buCode, st.detachment?.name].filter(Boolean).join(' - '),
    periodLabel: `${s.period.startDate} to ${s.period.endDate}`,
    statementDate: s.statementDate!,
    dueDate: s.dueDate!,
    vatRate: s.vatRate,
    totals: { wagesTotal: s.wagesTotal!, agencyFeeTotal: s.agencyFeeTotal!, vatAmount: s.vatAmount!, adjustments: s.adjustments!, totalAmount: s.totalAmount! },
    deductions: s.deductions,
    addOns: s.addOns,
    guards: guardsOf(st, new Map()).map((g) => ({
      name: g.name,
      position: g.position,
      lines: g.lines as StatementExport['guards'][number]['lines'],
    })),
    signatories: settings.signatories,
  };
}

/** Lines grouped per guard, in name order, each with what the guard was paid per hour of its category. */
function guardsOf(st: StatementWithLines, payrollRates: Map<number, RatesByCategory>) {
  const guards = new Map<number, { employeeId: number; employeeNo: string | null; name: string; position: string; lines: Array<Record<string, unknown>> }>();
  for (const l of st.lines) {
    const g = guards.get(l.employeeId) ?? { employeeId: l.employeeId, employeeNo: l.employee.employeeNo, name: fullName(l.employee), position: l.positionName, lines: [] };
    g.lines.push({
      id: l.id,
      category: l.category,
      rendered: l.renderedHours.toFixed(2),
      confirmed: l.confirmedHours.toFixed(2),
      wageRate: money(l.wageRate),
      agencyFeeRate: money(l.agencyFeeRate),
      wages: money(l.wagesAmount),
      agencyFee: money(l.agencyFeeAmount),
      payrollRate: payrollRates.get(l.employeeId)?.[l.category] ?? null,
    });
    guards.set(l.employeeId, g);
  }
  return [...guards.values()];
}

async function draftStatement(tx: Prisma.TransactionClient, id: number) {
  const st = await tx.billingStatement.findUnique({ where: { id } });
  if (!st) throw notFound('Billing statement');
  if (st.status !== 'DRAFT') throw conflict(`This statement is ${st.status.toLowerCase()} and can no longer change`);
  return st;
}

export const billingRoutes: FastifyPluginAsync = async (app) => {
  const canView = requireAnyPermission('billing.manage', 'reports.read');
  const canManage = requirePermission('billing.manage');

  app.get('/billing/statements', { preHandler: canView }, async (req) => {
    const q = ListQuery.parse(req.query);
    const rows = await prisma.billingStatement.findMany({
      where: { periodId: q.periodId, clientId: q.clientId, status: q.status },
      include: statementInclude,
      orderBy: [{ client: { name: 'asc' } }, { detachment: { name: 'asc' } }],
    });
    return rows.map(serializeStatement);
  });

  app.get('/billing/statements/:id', { preHandler: canView }, async (req) => {
    const st = await loadStatement(idParam(req.params));
    const payrollRates = await payrollRatesByEmployee(st.periodId, [...new Set(st.lines.map((l) => l.employeeId))]);
    return { ...serializeStatement(st), guards: guardsOf(st, payrollRates) };
  });

  /** Drafts statements from the approved DTR of a locked (or finalized) period. */
  app.post('/billing/statements/generate', { preHandler: canManage }, async (req, reply) => {
    const { periodId } = z.object({ periodId: z.number().int().positive() }).parse(req.body);
    const result = await prisma.$transaction(
      async (tx) => {
        await assertPeriodStatus(tx, periodId, ['LOCKED', 'FINALIZED'], 'Billing statements can be generated');
        const r = await generateStatements(tx, periodId);
        await audit(tx, req, { action: 'billing.generate', entity: 'payroll_period', entityId: periodId, after: r });
        return r;
      },
      { timeout: 120_000 },
    );
    return reply.status(201).send(result);
  });

  /** Edits a draft: apply the client's confirmation factor, correct confirmed hours, or set an adjustment. */
  app.put('/billing/statements/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    const input = StatementUpdateInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      await draftStatement(tx, id);
      if (input.confirmedFactor !== undefined) {
        const factor = dec(input.confirmedFactor);
        const lines = await tx.billingLine.findMany({ where: { statementId: id } });
        for (const l of lines) {
          await tx.billingLine.update({ where: { id: l.id }, data: { confirmedHours: confirmedHours(dec(l.renderedHours.toString()), factor).toFixed(2) } });
        }
      }
      for (const l of input.lines ?? []) {
        const updated = await tx.billingLine.updateMany({ where: { id: l.id, statementId: id }, data: { confirmedHours: l.confirmedHours } });
        if (!updated.count) throw badRequest(`Line ${l.id} is not on this statement`);
      }
      if (input.confirmedFactor !== undefined || input.lines?.length) {
        // Hand-set confirmed hours replace what a confirmed-hours add-on set, so the statement no longer lists it.
        const st = await tx.billingStatement.findUniqueOrThrow({ where: { id }, select: { addOns: true } });
        const addOns = afterManualConfirmed((st.addOns ?? []) as unknown as StatementAddOn[]);
        await tx.billingStatement.update({ where: { id }, data: { addOns: addOns as unknown as Prisma.InputJsonValue } });
      }
      if (input.adjustments !== undefined) await tx.billingStatement.update({ where: { id }, data: { adjustments: input.adjustments } });
      await recalcStatement(tx, id);
      await audit(tx, req, { action: 'billing.update', entity: 'billing_statement', entityId: id, after: input });
      return { id };
    });
  });

  /** Issues a draft: numbers it, dates it, and starts its payment terms. Issued statements don't change. */
  app.post('/billing/statements/:id/issue', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    const { statementDate } = IssueInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const st = await draftStatement(tx, id);
      const client = await tx.client.findUniqueOrThrow({ where: { id: st.clientId } });
      const settings = await getSettings(tx);
      const statementNo = await nextStatementNo(tx, settings.billing.statementPrefix, Number(statementDate.slice(0, 4)));
      await tx.billingStatement.update({
        where: { id },
        data: {
          status: 'ISSUED',
          statementNo,
          statementDate: toDate(statementDate)!,
          dueDate: toDate(addDays(statementDate, client.paymentTermsDays))!,
          issuedAt: new Date(),
        },
      });
      await audit(tx, req, { action: 'billing.issue', entity: 'billing_statement', entityId: id, after: { statementNo, statementDate } });
      return { statementNo };
    });
  });

  /** Removes a draft, e.g. for a detachment that shouldn't be billed. Issued statements are voided instead. */
  app.delete('/billing/statements/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await draftStatement(tx, id);
      await tx.billingStatement.delete({ where: { id } });
      await audit(tx, req, { action: 'billing.delete', entity: 'billing_statement', entityId: id, before });
      return { id };
    });
  });

  /** Voids an issued statement that has no payments applied. The number stays used. */
  app.post('/billing/statements/:id/void', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const st = await tx.billingStatement.findUnique({ where: { id }, include: { allocations: true } });
      if (!st) throw notFound('Billing statement');
      if (st.status !== 'ISSUED') throw conflict('Only an issued statement can be voided. Drafts can simply be regenerated.');
      if (st.allocations.length) throw conflict('Payments are applied to this statement. Remove them before voiding it.');
      await tx.billingStatement.update({ where: { id }, data: { status: 'VOID' } });
      await audit(tx, req, { action: 'billing.void', entity: 'billing_statement', entityId: id, before: { status: 'ISSUED' }, after: { status: 'VOID' } });
      return { status: 'VOID' };
    });
  });

  app.get('/billing/statements/:id/excel', { preHandler: canView }, async (req, reply) => {
    const st = await loadStatement(idParam(req.params));
    const data = await buildStatementWorkbook(statementExport(st, await getSettings(prisma)));
    const name = `Billing ${st.statementNo ?? 'draft'} ${st.detachment?.name ?? st.client.code} ${st.period.code}.xlsx`;
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="${name.replace(/[^\w .-]+/g, '_')}"`)
      .send(data);
  });
};
