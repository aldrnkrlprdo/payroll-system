import { periodAcceptsInputs, type PeriodStatus } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { conflict, notFound } from '../core/http/index.js';

export interface LockedPeriod {
  id: number;
  code: string;
  status: PeriodStatus;
}

/**
 * Reads a period inside the caller's transaction and locks its row: FOR SHARE for writes that
 * depend on its status, FOR UPDATE for status changes. A status change therefore waits for
 * every transaction that checked the status, and vice versa.
 */
export async function lockPeriodRow(tx: Prisma.TransactionClient, periodId: number, mode: 'share' | 'update'): Promise<LockedPeriod> {
  const rows =
    mode === 'share'
      ? await tx.$queryRaw<LockedPeriod[]>`SELECT id, code, status::text AS status FROM payroll_periods WHERE id = ${periodId} FOR SHARE`
      : await tx.$queryRaw<LockedPeriod[]>`SELECT id, code, status::text AS status FROM payroll_periods WHERE id = ${periodId} FOR UPDATE`;
  if (!rows[0]) throw notFound('Payroll period');
  return rows[0];
}

/** Requires the period to be in one of the statuses, inside the caller's transaction. */
export async function assertPeriodStatus(
  tx: Prisma.TransactionClient,
  periodId: number,
  allowed: readonly PeriodStatus[],
  what: string,
): Promise<LockedPeriod> {
  const period = await lockPeriodRow(tx, periodId, 'share');
  if (!allowed.includes(period.status)) {
    const need = allowed.map((s) => s.toLowerCase()).join(' or ');
    throw conflict(`Period ${period.code} is ${period.status.toLowerCase()}. ${what} only while it is ${need}.`);
  }
  return period;
}

/** Checks that a period still accepts inputs (DTR, leave, expenses, adjustments). */
export async function assertPeriodOpen(tx: Prisma.TransactionClient, periodId: number): Promise<{ code: string }> {
  const period = await lockPeriodRow(tx, periodId, 'share');
  if (!periodAcceptsInputs(period.status)) {
    throw conflict(`Period ${period.code} is ${period.status.toLowerCase()}. Its DTR can only change while it is open.`);
  }
  return { code: period.code };
}
