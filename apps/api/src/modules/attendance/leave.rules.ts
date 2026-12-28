import { isCreditedLeave, type LeaveType } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { toDate } from '../../shared/format.js';
import { conflict, notFound } from '../../core/http/index.js';
import { lockPeriodRow } from '../../shared/period-status.js';

/** Leave can only change while every cut-off it touches is open. Locks those periods for the transaction. */
export async function assertLeaveEditable(tx: Prisma.TransactionClient, startDate: string, endDate: string) {
  const periods = await tx.payrollPeriod.findMany({
    where: { startDate: { lte: toDate(endDate)! }, endDate: { gte: toDate(startDate)! } },
    select: { id: true },
  });
  for (const p of periods) {
    const period = await lockPeriodRow(tx, p.id, 'share');
    if (period.status !== 'OPEN') throw conflict(`Period ${period.code} is ${period.status.toLowerCase()}, so leave in it can't change`);
  }
}

/**
 * Whether leave is paid: sick and vacation leave is never paid to guards (no work, no pay) and is
 * paid to head office staff from their credits (payroll leaves what goes beyond them unpaid).
 */
export async function leaveIsPaid(tx: Prisma.TransactionClient, input: { employeeId: number; type: LeaveType; isPaid?: boolean }): Promise<boolean> {
  const employee = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { group: true } });
  if (!employee) throw notFound('Employee');
  return isCreditedLeave(input.type) ? employee.group === 'HEAD_OFFICE' : (input.isPaid ?? false);
}
