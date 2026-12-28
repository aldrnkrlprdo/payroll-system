import type { HourCategory } from '@payroll/shared';
import type { Db } from '../../infrastructure/database/prisma.js';
import type { LineDetails } from '../payroll/payroll.compute.js';

// Payroll and billing rates per hour, side by side: what a guard is paid for an hour of a category
// and what the client is billed for it.

export type RatesByCategory = Partial<Record<HourCategory, string>>;

const perHour = (amount: number, hours: number) => (hours > 0 ? (amount / hours).toFixed(2) : null);

/**
 * What each employee was paid per hour of each category in a period's payroll (the final run, else
 * the latest draft): the category's pay plus night differential, divided by its hours. Blended over
 * detachments when the guard worked at several with different wages. Empty before payroll is computed.
 */
export async function payrollRatesByEmployee(db: Db, periodId: number, employeeIds: number[]): Promise<Map<number, RatesByCategory>> {
  const run = await db.payrollRun.findFirst({ where: { periodId }, orderBy: [{ status: 'desc' }, { computedAt: 'desc' }], select: { id: true } });
  if (!run || !employeeIds.length) return new Map();
  const lines = await db.payrollLine.findMany({ where: { runId: run.id, employeeId: { in: employeeIds } }, select: { employeeId: true, details: true } });
  return new Map(
    lines.map((l) => {
      const categories = (l.details as unknown as LineDetails).categories;
      const rates: RatesByCategory = {};
      for (const [cat, c] of Object.entries(categories) as Array<[HourCategory, NonNullable<LineDetails['categories'][HourCategory]>]>) {
        const rate = perHour(Number(c.amount) + Number(c.nightDiff ?? 0), Number(c.hours));
        if (rate) rates[cat] = rate;
      }
      return [l.employeeId, rates];
    }),
  );
}

/**
 * What the client was billed per hour of each category for an employee in a period: wages plus
 * agency fee, divided by confirmed hours, over the period's statements that aren't void.
 */
export async function billingRatesOf(db: Db, periodId: number, employeeId: number): Promise<RatesByCategory> {
  const lines = await db.billingLine.findMany({
    where: { employeeId, statement: { periodId, status: { not: 'VOID' } } },
    select: { category: true, confirmedHours: true, wagesAmount: true, agencyFeeAmount: true },
  });
  const sums = new Map<HourCategory, { amount: number; hours: number }>();
  for (const l of lines) {
    const s = sums.get(l.category) ?? { amount: 0, hours: 0 };
    s.amount += Number(l.wagesAmount) + Number(l.agencyFeeAmount);
    s.hours += Number(l.confirmedHours);
    sums.set(l.category, s);
  }
  const rates: RatesByCategory = {};
  for (const [cat, s] of sums) {
    const rate = perHour(s.amount, s.hours);
    if (rate) rates[cat] = rate;
  }
  return rates;
}
