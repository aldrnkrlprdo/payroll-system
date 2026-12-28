import type { Prisma } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';

/** Which payroll lines: a whole run, or one line. */
export type LineWhere = { runId: number } | { id: number };

const periodOfLine = { select: { run: { select: { period: { select: { endDate: true } } } } } } as const;

const payslipLineInclude = {
  employee: { select: { employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true, position: { select: { name: true } } } },
  detachment: { select: { name: true } },
  run: { include: { period: true } },
} satisfies Prisma.PayrollLineInclude;

export const payslipsRepository = {
  /** Loan deductions of the lines, with each loan's deductions in final payrolls. */
  loanDeductions: (db: Db, where: LineWhere) =>
    db.payrollLineDeduction.findMany({
      where: { line: where },
      select: {
        lineId: true,
        agency: true,
        type: true,
        amount: true,
        line: periodOfLine,
        loan: {
          select: {
            principal: true,
            deductions: { where: { line: { run: { status: 'FINAL' } } }, select: { lineId: true, amount: true, line: periodOfLine } },
          },
        },
      },
      orderBy: { id: 'asc' },
    }),

  /** The lines, in name order. */
  lines: (db: Db, where: LineWhere) =>
    db.payrollLine.findMany({
      where,
      include: payslipLineInclude,
      orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }],
    }),

  /** The employees' lines in final payrolls paid from–before (by pay date). */
  finalLinesPaid: (db: Db, employeeIds: number[], from: Date, before: Date) =>
    db.payrollLine.findMany({
      where: { employeeId: { in: employeeIds }, run: { status: 'FINAL', period: { payDate: { gte: from, lt: before } } } },
      select: {
        id: true,
        employeeId: true,
        grossPay: true,
        sssEe: true,
        philhealthEe: true,
        pagibigEe: true,
        withholdingTax: true,
        sssEr: true,
        sssEc: true,
        philhealthEr: true,
        pagibigEr: true,
        run: { select: { period: { select: { endDate: true, payDate: true } } } },
      },
    }),

  stored: (db: Db, lineId: number) => db.payslip.findUnique({ where: { lineId } }),

  saveStored: (db: Db, lineId: number, fileKey: string) =>
    db.payslip.upsert({ where: { lineId }, update: { fileKey, generatedAt: new Date() }, create: { lineId, fileKey } }),

  run: (db: Db, id: number) => db.payrollRun.findUnique({ where: { id } }),
};

export type PayslipsRepository = typeof payslipsRepository;
