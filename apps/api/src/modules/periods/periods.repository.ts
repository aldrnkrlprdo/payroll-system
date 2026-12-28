import type { CutoffHalf, PeriodStatus } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';

// Data access for payroll periods and the counts their checklist needs.

export interface NewPeriod {
  code: string;
  half: CutoffHalf;
  startDate: Date;
  endDate: Date;
  payDate: Date;
}

export const periodsRepository = {
  listWithCommittedImports: (db: Db) =>
    db.payrollPeriod.findMany({
      orderBy: { startDate: 'desc' },
      include: { _count: { select: { dtrImports: { where: { status: 'COMMITTED' } } } } },
    }),

  find: (db: Db, id: number) => db.payrollPeriod.findUniqueOrThrow({ where: { id } }),

  findByCode: (db: Db, code: string) => db.payrollPeriod.findUnique({ where: { code } }),

  create: (db: Db, data: NewPeriod) => db.payrollPeriod.create({ data }),

  setPayDate: (db: Db, id: number, payDate: Date) => db.payrollPeriod.update({ where: { id }, data: { payDate } }),

  setStatus: (db: Db, id: number, status: PeriodStatus, byUserId: number | null) =>
    db.payrollPeriod.update({
      where: { id },
      data:
        status === 'LOCKED'
          ? { status, lockedAt: new Date(), lockedBy: byUserId }
          : status === 'FINALIZED'
            ? { status, finalizedAt: new Date(), finalizedBy: byUserId }
            : { status, lockedAt: null, lockedBy: null },
    }),

  /** How many records of each kind refer to the period (deletion is refused while any do). */
  usage: (db: Db, id: number) =>
    db.payrollPeriod.findUniqueOrThrow({
      where: { id },
      include: {
        _count: {
          select: {
            dtrImports: { where: { status: { not: 'DISCARDED' } } },
            dtrEntries: true,
            attendance: true,
            expenses: true,
            adjustments: true,
            sourceOf: true,
            runs: true,
            statements: true,
          },
        },
      },
    }),

  delete: async (db: Db, id: number) => {
    const discarded = await db.dtrImport.deleteMany({ where: { periodId: id } });
    await db.payrollPeriod.delete({ where: { id } });
    return { discardedImports: discarded.count };
  },

  /** Raw counts for the checklist; the service turns them into the checklist shape. */
  checklistCounts: async (db: Db, periodId: number) => {
    const period = await db.payrollPeriod.findUniqueOrThrow({ where: { id: periodId } });
    const [dtr, pendingImports, expenses, pendingLeave, run, statements] = await Promise.all([
      db.dtrEntry.groupBy({ by: ['employeeId', 'status'], where: { periodId, draft: false } }),
      db.dtrImport.count({ where: { periodId, status: { in: ['STAGED', 'VALIDATED'] } } }),
      db.expense.groupBy({ by: ['status'], where: { periodId }, _count: true }),
      db.leaveRecord.count({ where: { status: 'PENDING', draft: false, startDate: { lte: period.endDate }, endDate: { gte: period.startDate } } }),
      db.payrollRun.findFirst({ where: { periodId }, orderBy: { computedAt: 'desc' }, include: { _count: { select: { lines: true } } } }),
      db.billingStatement.groupBy({ by: ['status'], where: { periodId }, _count: true }),
    ]);
    const payslipsStored = run ? await db.payslip.count({ where: { line: { runId: run.id } } }) : 0;
    return { dtr, pendingImports, expenses, pendingLeave, run, statements, payslipsStored };
  },

  countDraftRuns: (db: Db, periodId: number) => db.payrollRun.count({ where: { periodId, status: 'DRAFT' } }),

  latestDraftRun: (db: Db, periodId: number) =>
    db.payrollRun.findFirst({ where: { periodId, status: 'DRAFT' }, orderBy: { computedAt: 'desc' } }),

  countIssuedStatements: (db: Db, periodId: number) => db.billingStatement.count({ where: { periodId, status: 'ISSUED' } }),

  /** Removes what reopening invalidates: the draft run and draft statements. */
  discardDrafts: async (db: Db, periodId: number) => {
    const runs = await db.payrollRun.deleteMany({ where: { periodId, status: 'DRAFT' } });
    const statements = await db.billingStatement.deleteMany({ where: { periodId, status: 'DRAFT' } });
    return { runs: runs.count, statements: statements.count };
  },

  /** Makes the run final and marks the reimbursements it paid. */
  finalizeRun: async (db: Db, periodId: number, runId: number) => {
    await db.payrollRun.update({ where: { id: runId }, data: { status: 'FINAL' } });
    const paid = await db.expense.updateMany({ where: { periodId, status: 'APPROVED', payrollLine: { runId } }, data: { status: 'PAID' } });
    return { expensesPaid: paid.count };
  },
};

export type PeriodsRepository = typeof periodsRepository;
