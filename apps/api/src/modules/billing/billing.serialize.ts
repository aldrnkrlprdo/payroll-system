import type { BillingDeduction, StatementAddOn } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { isoDate, money } from '../../shared/format.js';
import type { getSettings } from '../../shared/settings.js';
import { fullName } from '../employees/employees.service.js';
import type { StatementExport } from './billing.excel.js';
import type { RatesByCategory } from './billing.rates.js';

// How statements are shown: on screen, in collections, and in the client's Excel copy.

const cents = (v: { toString(): string }) => Math.round(Number(v.toString()) * 100);

export const statementInclude = {
  client: { select: { id: true, code: true, name: true, paymentTermsDays: true } },
  detachment: { select: { id: true, name: true, buCode: true } },
  period: { select: { id: true, code: true, startDate: true, endDate: true, status: true } },
  allocations: { select: { amount: true } },
} satisfies Prisma.BillingStatementInclude;
export type StatementRow = Prisma.BillingStatementGetPayload<{ include: typeof statementInclude }>;

/** A statement with its lines in guard-name order. */
export const statementWithLines = {
  ...statementInclude,
  lines: {
    include: { employee: { select: { employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true } } },
    orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }, { category: 'asc' }],
  },
} satisfies Prisma.BillingStatementInclude;
export type StatementWithLines = Prisma.BillingStatementGetPayload<{ include: typeof statementWithLines }>;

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

/** Lines grouped per guard, in name order, each with what the guard was paid per hour of its category. */
export function guardsOf(st: StatementWithLines, payrollRates: Map<number, RatesByCategory>) {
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
