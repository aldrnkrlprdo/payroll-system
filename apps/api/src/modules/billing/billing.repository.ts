import type { Prisma } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';
import { statementInclude, statementWithLines, type StatementRow, type StatementWithLines } from './billing.serialize.js';

export const billingRepository = {
  list: (db: Db, where: Prisma.BillingStatementWhereInput): Promise<StatementRow[]> =>
    db.billingStatement.findMany({ where, include: statementInclude, orderBy: [{ client: { name: 'asc' } }, { detachment: { name: 'asc' } }] }),

  withLines: (db: Db, id: number): Promise<StatementWithLines | null> => db.billingStatement.findUnique({ where: { id }, include: statementWithLines }),
  find: (db: Db, id: number) => db.billingStatement.findUnique({ where: { id } }),
  withAllocations: (db: Db, id: number) => db.billingStatement.findUnique({ where: { id }, include: { allocations: true } }),
  addOnsOf: (db: Db, id: number) => db.billingStatement.findUniqueOrThrow({ where: { id }, select: { addOns: true } }),
  update: (db: Db, id: number, data: Prisma.BillingStatementUncheckedUpdateInput) => db.billingStatement.update({ where: { id }, data }),
  delete: (db: Db, id: number) => db.billingStatement.delete({ where: { id } }),

  lines: (db: Db, statementId: number) => db.billingLine.findMany({ where: { statementId } }),
  setConfirmed: (db: Db, lineId: number, confirmedHours: string) => db.billingLine.update({ where: { id: lineId }, data: { confirmedHours } }),
  /** Sets a line's confirmed hours if the line is on the statement; whether it was. */
  setConfirmedOn: async (db: Db, statementId: number, lineId: number, confirmedHours: string) =>
    (await db.billingLine.updateMany({ where: { id: lineId, statementId }, data: { confirmedHours } })).count > 0,

  client: (db: Db, id: number) => db.client.findUniqueOrThrow({ where: { id } }),
};

export type BillingRepository = typeof billingRepository;
