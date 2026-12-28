import type { Prisma } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';

const expenseInclude = {
  employee: { select: { employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true } },
  attachments: { select: { id: true, fileName: true, mimeType: true, size: true } },
} satisfies Prisma.ExpenseInclude;

export type ExpenseRow = Prisma.ExpenseGetPayload<{ include: typeof expenseInclude }>;

export const expensesRepository = {
  list: (db: Db, periodId: number, status?: Prisma.ExpenseWhereInput['status']): Promise<ExpenseRow[]> =>
    db.expense.findMany({
      where: { periodId, status },
      include: expenseInclude,
      orderBy: [{ employee: { lastName: 'asc' } }, { expenseDate: 'asc' }],
    }),

  userNames: async (db: Db, ids: number[]) =>
    new Map((await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName])),

  employeeExists: async (db: Db, id: number) => (await db.employee.findUnique({ where: { id }, select: { id: true } })) !== null,

  find: (db: Db, id: number) => db.expense.findUnique({ where: { id } }),
  findMany: (db: Db, ids: number[]) => db.expense.findMany({ where: { id: { in: ids } } }),
  create: (db: Db, data: Prisma.ExpenseUncheckedCreateInput) => db.expense.create({ data }),
  update: (db: Db, id: number, data: Prisma.ExpenseUncheckedUpdateInput) => db.expense.update({ where: { id }, data }),
  delete: (db: Db, id: number) => db.expense.delete({ where: { id } }),
  decide: async (db: Db, ids: number[], data: Prisma.ExpenseUncheckedUpdateManyInput) => (await db.expense.updateMany({ where: { id: { in: ids } }, data })).count,

  attachment: (db: Db, expenseId: number, id: number) => db.expenseAttachment.findFirst({ where: { id, expenseId } }),
  addAttachment: (db: Db, data: Prisma.ExpenseAttachmentUncheckedCreateInput) => db.expenseAttachment.create({ data }),
  deleteAttachment: (db: Db, id: number) => db.expenseAttachment.delete({ where: { id } }),
};

export type ExpensesRepository = typeof expensesRepository;
