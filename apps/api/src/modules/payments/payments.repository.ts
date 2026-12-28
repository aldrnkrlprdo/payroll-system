import { Prisma } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';
import { statementInclude, type StatementRow } from '../billing/billing.serialize.js';

const paymentInclude = {
  client: { select: { code: true, name: true } },
  detachment: { select: { id: true, name: true } },
  allocations: { include: { statement: { select: { id: true, statementNo: true } } } },
  attachments: { select: { id: true, fileName: true, mimeType: true, size: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.PaymentInclude;

export type PaymentRow = Prisma.PaymentGetPayload<{ include: typeof paymentInclude }>;

export const paymentsRepository = {
  /** Issued statements, by client then due date. */
  issuedStatements: (db: Db, filter: { clientId?: number; detachmentId?: number }): Promise<StatementRow[]> =>
    db.billingStatement.findMany({
      where: { status: 'ISSUED', clientId: filter.clientId, detachmentId: filter.detachmentId },
      include: statementInclude,
      orderBy: [{ client: { name: 'asc' } }, { dueDate: 'asc' }],
    }),

  list: (db: Db, filter: { clientId?: number; detachmentId?: number }): Promise<PaymentRow[]> =>
    db.payment.findMany({
      where: { clientId: filter.clientId, detachmentId: filter.detachmentId },
      include: paymentInclude,
      orderBy: [{ receivedDate: 'desc' }, { id: 'desc' }],
      take: 500,
    }),

  exists: async (db: Db, id: number) => (await db.payment.findUnique({ where: { id }, select: { id: true } })) !== null,
  withAllocations: (db: Db, id: number) => db.payment.findUnique({ where: { id }, include: { allocations: true } }),
  create: (db: Db, data: Prisma.PaymentUncheckedCreateInput) => db.payment.create({ data }),
  update: (db: Db, id: number, data: Prisma.PaymentUncheckedUpdateInput) => db.payment.update({ where: { id }, data }),
  delete: (db: Db, id: number) => db.payment.delete({ where: { id } }),

  detachment: (db: Db, id: number) => db.detachment.findUnique({ where: { id }, select: { clientId: true, name: true } }),

  /** The statements with their allocations, locked so two payments can't both use the same balance. */
  async lockStatements(db: Db, ids: number[]) {
    await db.$queryRaw`SELECT id FROM billing_statements WHERE id IN (${Prisma.join(ids)}) FOR UPDATE`;
    return db.billingStatement.findMany({ where: { id: { in: ids } }, include: { allocations: true } });
  },

  attachment: (db: Db, paymentId: number, id: number) => db.paymentAttachment.findFirst({ where: { id, paymentId } }),
  addAttachment: (db: Db, data: Prisma.PaymentAttachmentUncheckedCreateInput) => db.paymentAttachment.create({ data }),
  deleteAttachment: (db: Db, id: number) => db.paymentAttachment.delete({ where: { id } }),
};

export type PaymentsRepository = typeof paymentsRepository;
