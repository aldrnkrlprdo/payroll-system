import type { Prisma } from '@prisma/client';
import { money } from '../../shared/format.js';
import { fullName } from '../employees/employees.service.js';
import type { LineDetails } from './payroll.compute.js';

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

export const lineInclude = {
  employee: { select: { employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true, position: { select: { name: true } } } },
  detachment: { select: { name: true, client: { select: { code: true } } } },
} satisfies Prisma.PayrollLineInclude;
export type LineRow = Prisma.PayrollLineGetPayload<{ include: typeof lineInclude }>;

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

/** Run totals of every money column, to the centavo. */
export function totals(lines: readonly LineRow[]): Record<Amount | 'leavePay', string> {
  const sum = (get: (l: LineRow) => string | number) => (lines.reduce((n, l) => n + Math.round(Number(get(l)) * 100), 0) / 100).toFixed(2);
  return {
    ...(Object.fromEntries(LINE_AMOUNTS.map((k) => [k, sum((l) => l[k].toString())])) as Record<Amount, string>),
    leavePay: sum((l) => (l.details as unknown as LineDetails).leavePay ?? '0'),
  };
}
