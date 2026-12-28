import type { Prisma } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';
import { employeeInclude, type EmployeeRow } from './employees.domain.js';

const byName: Prisma.EmployeeOrderByWithRelationInput[] = [{ lastName: 'asc' }, { firstName: 'asc' }];

export const employeesRepository = {
  count: (db: Db, where: Prisma.EmployeeWhereInput) => db.employee.count({ where }),
  page: (db: Db, where: Prisma.EmployeeWhereInput, orderBy: Prisma.EmployeeOrderByWithRelationInput[], skip: number, take: number): Promise<EmployeeRow[]> =>
    db.employee.findMany({ where, include: employeeInclude, orderBy, skip, take }),
  byIds: (db: Db, ids: number[]): Promise<EmployeeRow[]> => db.employee.findMany({ where: { id: { in: ids } }, include: employeeInclude }),
  /** The matching employees' numbers, in name order. */
  numbers: (db: Db, where: Prisma.EmployeeWhereInput, orderBy: Prisma.EmployeeOrderByWithRelationInput[]) =>
    db.employee.findMany({ where, select: { id: true, employeeNo: true }, orderBy }),
  /** The matching employees' current detachments, in name order. */
  currentPosts: (db: Db, where: Prisma.EmployeeWhereInput, orderBy: Prisma.EmployeeOrderByWithRelationInput[]) =>
    db.employee.findMany({
      where,
      select: { id: true, assignments: { where: { endDate: null }, orderBy: { startDate: 'desc' }, take: 1, select: { detachment: { select: { name: true } } } } },
      orderBy,
    }),

  find: (db: Db, id: number): Promise<EmployeeRow | null> => db.employee.findUnique({ where: { id }, include: employeeInclude }),
  findPlain: (db: Db, id: number) => db.employee.findUnique({ where: { id } }),
  all: (db: Db): Promise<EmployeeRow[]> => db.employee.findMany({ include: employeeInclude }),
  allByName: (db: Db): Promise<EmployeeRow[]> => db.employee.findMany({ include: employeeInclude, orderBy: byName }),
  setContractualDeductions: (db: Db, id: number, deductions: Prisma.EmployeeUpdateInput['contractualDeductions']): Promise<EmployeeRow> =>
    db.employee.update({ where: { id }, data: { contractualDeductions: deductions }, include: employeeInclude }),
  withUsage: (db: Db, id: number) =>
    db.employee.findUnique({
      where: { id },
      include: {
        ...employeeInclude,
        _count: { select: { dtrEntries: true, leaveRecords: true, attendance: true, expenses: true, payrollLines: true, adjustments: true, billingLines: true } },
      },
    }),
  delete: (db: Db, id: number) => db.employee.delete({ where: { id } }),

  rates: (db: Db, employeeId: number) => db.employeeRate.findMany({ where: { employeeId }, orderBy: { effectiveFrom: 'desc' } }),
  assignments: (db: Db, employeeId: number) =>
    db.employeeAssignment.findMany({ where: { employeeId }, orderBy: { startDate: 'desc' }, include: { detachment: { select: { name: true, client: { select: { code: true } } } } } }),

  // ─── Bulk upload lookups ──────────────────────────────────────────────────
  activePositions: (db: Db) => db.position.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),
  activeDetachments: (db: Db) =>
    db.detachment.findMany({ where: { isActive: true }, orderBy: [{ client: { name: 'asc' } }, { name: 'asc' }], include: { client: { select: { code: true } } } }),

  // ─── Loans ────────────────────────────────────────────────────────────────
  loans: (db: Db, employeeId: number) => db.employeeLoan.findMany({ where: { employeeId }, orderBy: [{ endDate: 'asc' }, { startDate: 'desc' }] }),
  loan: (db: Db, id: number) => db.employeeLoan.findUnique({ where: { id } }),
  loanWithDeductions: (db: Db, id: number) => db.employeeLoan.findUnique({ where: { id }, include: { _count: { select: { deductions: true } } } }),
  createLoan: (db: Db, data: Prisma.EmployeeLoanUncheckedCreateInput) => db.employeeLoan.create({ data }),
  updateLoan: (db: Db, id: number, data: Prisma.EmployeeLoanUncheckedUpdateInput) => db.employeeLoan.update({ where: { id }, data }),
  deleteLoan: (db: Db, id: number) => db.employeeLoan.delete({ where: { id } }),

  // ─── Allowances ───────────────────────────────────────────────────────────
  allowances: (db: Db, employeeId: number) => db.employeeAllowance.findMany({ where: { employeeId }, orderBy: [{ name: 'asc' }, { startDate: 'desc' }] }),
  allowance: (db: Db, id: number) => db.employeeAllowance.findUnique({ where: { id } }),
  /** The employee's other entries under the name (any case). */
  allowancesNamed: (db: Db, employeeId: number, name: string, exceptId?: number) =>
    db.employeeAllowance.findMany({ where: { employeeId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) } }),
  createAllowance: (db: Db, data: Prisma.EmployeeAllowanceUncheckedCreateInput) => db.employeeAllowance.create({ data }),
  updateAllowance: (db: Db, id: number, data: Prisma.EmployeeAllowanceUncheckedUpdateInput) => db.employeeAllowance.update({ where: { id }, data }),
  deleteAllowance: (db: Db, id: number) => db.employeeAllowance.delete({ where: { id } }),
};

export type EmployeesRepository = typeof employeesRepository;
