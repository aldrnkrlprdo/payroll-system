import type { Prisma } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';
import type { DatedRow } from '../../shared/effective-dating.js';

// Data access for government rate tables, holidays and the rate-chain definitions.

/**
 * One effective-dated rate table: a chain of rows where each ends the day before the next starts.
 * The service runs the same create / correct / delete rules over every chain (template method);
 * each definition supplies only its table's queries. `scope` narrows a chain (per detachment).
 */
export interface RateChain<Row extends DatedRow, Data> {
  /** Table name, for the lock that serialises corrections. A constant, never user input. */
  table: string;
  label: string;
  entity: string;
  action: string;
  /** Which finalized periods used a row: PhilHealth and Pag-IBIG by pay date, wages by cut-off end. */
  usedBy: 'payDate' | 'endDate';
  findCurrent(db: Db, scope?: number): Promise<Row | null>;
  findChain(db: Db, scope?: number): Promise<Row[]>;
  setEnd(db: Db, id: number, effectiveTo: Date | null): Promise<unknown>;
  create(db: Db, data: Data, scope?: number): Promise<Row>;
  update(db: Db, id: number, data: Data): Promise<Row>;
  delete(db: Db, id: number): Promise<unknown>;
}

type PhilhealthData = Omit<Prisma.PhilhealthRateUncheckedCreateInput, 'id'>;
type PagibigData = Omit<Prisma.PagibigRateUncheckedCreateInput, 'id'>;
type WageData = Pick<Prisma.MinimumWageUncheckedCreateInput, 'dailyRate' | 'wageOrder' | 'effectiveFrom'>;

export const philhealthChain: RateChain<Prisma.PhilhealthRateGetPayload<object>, PhilhealthData> = {
  table: 'philhealth_rates',
  label: 'PhilHealth rate',
  entity: 'philhealth_rate',
  action: 'philhealthRate',
  usedBy: 'payDate',
  findCurrent: (db) => db.philhealthRate.findFirst({ where: { effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } }),
  findChain: (db) => db.philhealthRate.findMany(),
  setEnd: (db, id, effectiveTo) => db.philhealthRate.update({ where: { id }, data: { effectiveTo } }),
  create: (db, data) => db.philhealthRate.create({ data }),
  update: (db, id, data) => db.philhealthRate.update({ where: { id }, data }),
  delete: (db, id) => db.philhealthRate.delete({ where: { id } }),
};

export const pagibigChain: RateChain<Prisma.PagibigRateGetPayload<object>, PagibigData> = {
  table: 'pagibig_rates',
  label: 'Pag-IBIG rate',
  entity: 'pagibig_rate',
  action: 'pagibigRate',
  usedBy: 'payDate',
  findCurrent: (db) => db.pagibigRate.findFirst({ where: { effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } }),
  findChain: (db) => db.pagibigRate.findMany(),
  setEnd: (db, id, effectiveTo) => db.pagibigRate.update({ where: { id }, data: { effectiveTo } }),
  create: (db, data) => db.pagibigRate.create({ data }),
  update: (db, id, data) => db.pagibigRate.update({ where: { id }, data }),
  delete: (db, id) => db.pagibigRate.delete({ where: { id } }),
};

/** Minimum wages form one chain per detachment: the scope is the detachment id. */
export const minimumWageChain: RateChain<Prisma.MinimumWageGetPayload<object>, WageData> = {
  table: 'minimum_wages',
  label: 'minimum wage',
  entity: 'minimum_wage',
  action: 'minimumWage',
  usedBy: 'endDate',
  findCurrent: (db, detachmentId) => db.minimumWage.findFirst({ where: { detachmentId, effectiveTo: null }, orderBy: { effectiveFrom: 'desc' } }),
  findChain: (db, detachmentId) => db.minimumWage.findMany({ where: { detachmentId } }),
  setEnd: (db, id, effectiveTo) => db.minimumWage.update({ where: { id }, data: { effectiveTo } }),
  create: (db, data, detachmentId) => db.minimumWage.create({ data: { ...data, detachmentId: detachmentId! } }),
  update: (db, id, data) => db.minimumWage.update({ where: { id }, data }),
  delete: (db, id) => db.minimumWage.delete({ where: { id } }),
};

const holidayDetachments = { detachments: { select: { detachment: { select: { id: true, name: true } } }, orderBy: { detachment: { name: 'asc' } } } } as const;

export const govTablesRepository = {
  /** Serialises changes to one rate table for the rest of the transaction. */
  lockTable: (db: Db, table: string) => db.$executeRawUnsafe(`LOCK TABLE "${table}" IN SHARE ROW EXCLUSIVE MODE`),

  latestScheduleDates: async (db: Db) => {
    const [sss, tax, rules] = await Promise.all([
      db.sssBracket.findFirst({ orderBy: { effectiveFrom: 'desc' } }),
      db.taxBracket.findFirst({ orderBy: { effectiveFrom: 'desc' } }),
      db.payRule.findFirst({ orderBy: { effectiveFrom: 'desc' } }),
    ]);
    return { sssFrom: sss?.effectiveFrom ?? null, taxFrom: tax?.effectiveFrom ?? null, rulesFrom: rules?.effectiveFrom ?? null };
  },

  sssSchedule: (db: Db, effectiveFrom: Date) => db.sssBracket.findMany({ where: { effectiveFrom }, orderBy: { rangeFrom: 'asc' } }),
  taxSchedule: (db: Db, effectiveFrom: Date) => db.taxBracket.findMany({ where: { effectiveFrom }, orderBy: [{ frequency: 'asc' }, { rangeFrom: 'asc' }] }),
  payRules: (db: Db, effectiveFrom: Date) => db.payRule.findMany({ where: { effectiveFrom } }),
  philhealthHistory: (db: Db) => db.philhealthRate.findMany({ orderBy: { effectiveFrom: 'desc' } }),
  pagibigHistory: (db: Db) => db.pagibigRate.findMany({ orderBy: { effectiveFrom: 'desc' } }),
  minimumWageHistory: (db: Db) =>
    db.minimumWage.findMany({
      orderBy: [{ detachment: { client: { name: 'asc' } } }, { detachment: { name: 'asc' } }, { effectiveFrom: 'desc' }],
      include: { detachment: { select: { name: true, client: { select: { code: true } } } } },
    }),

  findMinimumWage: (db: Db, id: number) => db.minimumWage.findUnique({ where: { id } }),
  findDetachments: (db: Db, ids: number[]) => db.detachment.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),

  /** The latest finalized period matching the dates, if any. */
  latestFinalizedPeriod: (db: Db, where: Prisma.PayrollPeriodWhereInput) =>
    db.payrollPeriod.findFirst({ where: { status: 'FINALIZED', ...where }, orderBy: { startDate: 'desc' }, select: { code: true } }),

  holidaysBetween: (db: Db, from: Date, to: Date) =>
    db.holiday.findMany({ where: { date: { gte: from, lte: to } }, orderBy: { date: 'asc' }, include: holidayDetachments }),

  findHoliday: (db: Db, id: number) => db.holiday.findUnique({ where: { id } }),
  findHolidayWithDetachments: (db: Db, id: number) => db.holiday.findUnique({ where: { id }, include: { detachments: true } }),

  createHoliday: (db: Db, data: { date: Date; name: string; type: 'REGULAR' | 'SPECIAL' }, detachmentIds: number[]) =>
    db.holiday.create({ data: { ...data, detachments: { create: detachmentIds.map((detachmentId) => ({ detachmentId })) } }, include: { detachments: true } }),

  updateHoliday: (db: Db, id: number, data: { date: Date; name: string; type: 'REGULAR' | 'SPECIAL' }, detachmentIds: number[]) =>
    db.holiday.update({
      where: { id },
      data: { ...data, detachments: { deleteMany: {}, create: detachmentIds.map((detachmentId) => ({ detachmentId })) } },
      include: { detachments: true },
    }),

  deleteHoliday: (db: Db, id: number) => db.holiday.delete({ where: { id } }),
};

export type GovTablesRepository = typeof govTablesRepository;
