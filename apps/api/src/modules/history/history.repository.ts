import type { Prisma } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';
import type { PeriodLookup } from './history.rules.js';

export const historyRepository = {
  loanIdsOf: async (db: Db, employeeId: number) =>
    (await db.employeeLoan.findMany({ where: { employeeId }, select: { id: true } })).map((l) => l.id),

  /** Audit entries matching the filter, newest first, with the user's name. */
  entries: (db: Db, where: Prisma.AuditLogWhereInput, take: number) =>
    db.auditLog.findMany({ where, include: { user: { select: { fullName: true } } }, orderBy: { id: 'desc' }, take }),

  periodLookup: (db: Db): PeriodLookup => ({
    runs: (ids) => db.payrollRun.findMany({ where: { id: { in: ids } }, select: { id: true, periodId: true } }),
    periods: (ids) => db.payrollPeriod.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, startDate: true, endDate: true } }),
  }),
};

export type HistoryRepository = typeof historyRepository;
