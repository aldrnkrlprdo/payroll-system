import type { Prisma } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';
import { lineInclude } from './payroll.serialize.js';

const adjustmentInclude = {
  employee: { select: { employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true } },
  sourcePeriod: { select: { code: true } },
} satisfies Prisma.PayrollAdjustmentInclude;

export const payrollRepository = {
  /** The period's current run: final, else the latest draft. */
  currentRun: (db: Db, periodId: number) => db.payrollRun.findFirst({ where: { periodId }, orderBy: [{ status: 'desc' }, { computedAt: 'desc' }] }),

  runWithLines: (db: Db, id: number) =>
    db.payrollRun.findUnique({
      where: { id },
      include: { period: true, lines: { include: lineInclude, orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }] } },
    }),

  userName: async (db: Db, id: number) => (await db.user.findUnique({ where: { id }, select: { fullName: true } }))?.fullName ?? null,
  storedPayslips: (db: Db, runId: number) => db.payslip.count({ where: { line: { runId } } }),
  deleteDrafts: async (db: Db, periodId: number) => (await db.payrollRun.deleteMany({ where: { periodId, status: 'DRAFT' } })).count,

  line: (db: Db, id: number) =>
    db.payrollLine.findUnique({
      where: { id },
      include: { ...lineInclude, run: { include: { period: true } }, expenses: { select: { id: true, category: true, description: true, amount: true } } },
    }),

  employeeExists: async (db: Db, id: number) => (await db.employee.findUnique({ where: { id }, select: { id: true } })) !== null,

  adjustmentsOf: (db: Db, periodId: number, employeeId: number) => db.payrollAdjustment.findMany({ where: { periodId, employeeId } }),
  adjustments: (db: Db, periodId: number) => db.payrollAdjustment.findMany({ where: { periodId }, include: adjustmentInclude, orderBy: { createdAt: 'desc' } }),
  adjustment: (db: Db, id: number) => db.payrollAdjustment.findUnique({ where: { id } }),
  createAdjustment: (db: Db, data: Prisma.PayrollAdjustmentUncheckedCreateInput) => db.payrollAdjustment.create({ data }),
  updateAdjustment: (db: Db, id: number, data: Prisma.PayrollAdjustmentUncheckedUpdateInput) => db.payrollAdjustment.update({ where: { id }, data }),
  deleteAdjustment: (db: Db, id: number) => db.payrollAdjustment.delete({ where: { id } }),
};

export type PayrollRepository = typeof payrollRepository;
