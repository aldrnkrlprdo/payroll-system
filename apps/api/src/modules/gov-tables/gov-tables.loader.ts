import { dec, type Dec, type RateTables } from '@payroll/payroll-engine';
import type { PayFrequency } from '@payroll/shared';
import type { Prisma, PrismaClient } from '@prisma/client';
import { toDate } from '../../shared/format.js';
import { badRequest } from '../../core/http/index.js';

type Db = Prisma.TransactionClient | PrismaClient;

const d = (v: Prisma.Decimal): Dec => dec(v.toString());

/** Rows in force on a date: effective from on or before it, not yet ended. */
export const inForce = (iso: string) => {
  const date = toDate(iso)!;
  return { effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: date } }] };
};

/** The latest effective-from date of a schedule (SSS, tax, pay rules) on or before a date. */
async function latestSchedule(
  find: (where: { effectiveFrom: { lte: Date } }) => Promise<{ effectiveFrom: Date } | null>,
  iso: string,
): Promise<Date | null> {
  return (await find({ effectiveFrom: { lte: toDate(iso)! } }))?.effectiveFrom ?? null;
}

/**
 * Government rate tables in force on a date (the period's pay date), shaped for the payroll engine.
 * `ids` are the table rows used, for the payroll line snapshot.
 */
export async function loadRateTables(db: Db, onDate: string, frequency: PayFrequency): Promise<RateTables> {
  const desc = { orderBy: { effectiveFrom: 'desc' as const } };
  const [sssFrom, taxFrom, rulesFrom, philhealth, pagibig] = await Promise.all([
    latestSchedule((where) => db.sssBracket.findFirst({ where, ...desc, select: { effectiveFrom: true } }), onDate),
    latestSchedule((where) => db.taxBracket.findFirst({ where: { ...where, frequency }, ...desc, select: { effectiveFrom: true } }), onDate),
    latestSchedule((where) => db.payRule.findFirst({ where, ...desc, select: { effectiveFrom: true } }), onDate),
    db.philhealthRate.findFirst({ where: inForce(onDate), ...desc }),
    db.pagibigRate.findFirst({ where: inForce(onDate), ...desc }),
  ]);
  if (!sssFrom || !taxFrom || !rulesFrom || !philhealth || !pagibig) {
    throw badRequest(`Government tables are missing for ${onDate}. Check Rates & tables.`);
  }
  const [sss, tax, rules] = await Promise.all([
    db.sssBracket.findMany({ where: { effectiveFrom: sssFrom }, orderBy: { rangeFrom: 'asc' } }),
    db.taxBracket.findMany({ where: { effectiveFrom: taxFrom, frequency }, orderBy: { rangeFrom: 'asc' } }),
    db.payRule.findMany({ where: { effectiveFrom: rulesFrom } }),
  ]);
  return {
    sss: sss.map((b) => ({
      id: b.id,
      rangeFrom: d(b.rangeFrom),
      rangeTo: b.rangeTo ? d(b.rangeTo) : null,
      msc: d(b.msc),
      eeRegular: d(b.eeRegular),
      erRegular: d(b.erRegular),
      ec: d(b.ec),
      eeMpf: d(b.eeMpf),
      erMpf: d(b.erMpf),
    })),
    philhealth: { premiumRate: d(philhealth.premiumRate), eeShare: d(philhealth.eeShare), floor: d(philhealth.floor), ceiling: d(philhealth.ceiling) },
    pagibig: {
      lowThreshold: d(pagibig.lowThreshold),
      eeRateLow: d(pagibig.eeRateLow),
      eeRateHigh: d(pagibig.eeRateHigh),
      erRate: d(pagibig.erRate),
      maxFundSalary: d(pagibig.maxFundSalary),
    },
    tax: tax.map((b) => ({ id: b.id, rangeFrom: d(b.rangeFrom), baseTax: d(b.baseTax), rate: d(b.rate) })),
    payRules: rules.map((r) => ({ dayType: r.dayType, dayMultiplier: d(r.dayMultiplier), otMultiplier: d(r.otMultiplier) })),
    ndRate: d(rules[0]!.ndRate),
  };
}

/** Minimum daily wages in force on a date, by detachment id. */
export async function minimumWages(db: Db, onDate: string): Promise<Map<number, Dec>> {
  const rows = await db.minimumWage.findMany({ where: inForce(onDate), orderBy: { effectiveFrom: 'asc' } });
  return new Map(rows.map((r) => [r.detachmentId, d(r.dailyRate)]));
}
