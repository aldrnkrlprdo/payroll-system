import { z } from 'zod';
import { IsoDate } from './employees.js';

export const LeaveType = z.enum(['VACATION', 'SICK', 'EMERGENCY', 'SERVICE_INCENTIVE', 'MATERNITY', 'PATERNITY', 'SOLO_PARENT', 'OTHER']);
export type LeaveType = z.infer<typeof LeaveType>;

export const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
  VACATION: 'Vacation',
  SICK: 'Sick',
  EMERGENCY: 'Emergency',
  SERVICE_INCENTIVE: 'Service incentive',
  MATERNITY: 'Maternity',
  PATERNITY: 'Paternity',
  SOLO_PARENT: 'Solo parent',
  OTHER: 'Other',
};

export const LeaveInput = z
  .object({
    employeeId: z.number().int().positive(),
    type: LeaveType,
    startDate: IsoDate,
    endDate: IsoDate,
    /** Working days of leave in the range (rest days excluded), e.g. 2 or 0.5. */
    days: z
      .string()
      .trim()
      .regex(/^\d{1,3}(\.\d{1,2})?$/, 'Enter the number of days, e.g. 2 or 0.5'),
    /** Paid leave is paid at the daily rate in the payroll of the cut-offs it falls in. */
    isPaid: z.boolean().default(false),
    remarks: z.string().trim().max(300).optional(),
  })
  .refine((v) => v.endDate >= v.startDate, { path: ['endDate'], message: 'Ends before it starts' })
  .refine((v) => Number(v.days) > 0, { path: ['days'], message: 'Enter more than 0 days' });
export type LeaveInput = z.input<typeof LeaveInput>;

export const AttendanceFlagType = z.enum(['AWOL', 'ABSENT']);
export type AttendanceFlagType = z.infer<typeof AttendanceFlagType>;
export const ATTENDANCE_FLAG_LABELS: Record<AttendanceFlagType, string> = { AWOL: 'AWOL', ABSENT: 'Absent' };

export const AttendanceFlagInput = z.object({
  employeeId: z.number().int().positive(),
  periodId: z.number().int().positive(),
  date: IsoDate,
  type: AttendanceFlagType,
  remarks: z.string().trim().max(300).optional(),
});
export type AttendanceFlagInput = z.input<typeof AttendanceFlagInput>;

const dayMs = 86_400_000;
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / dayMs;

/**
 * The part of a leave that falls in a date range, in leave days: all of it when the leave is
 * inside the range, otherwise prorated by calendar days. Rounded to 2 decimals.
 */
export function leaveDaysInRange(leave: { startDate: string; endDate: string; days: number }, from: string, to: string): number {
  const start = Math.max(day(leave.startDate), day(from));
  const end = Math.min(day(leave.endDate), day(to));
  if (end < start) return 0;
  const span = day(leave.endDate) - day(leave.startDate) + 1;
  const overlap = end - start + 1;
  return Math.round(((leave.days * overlap) / span) * 100) / 100;
}

/** Leave types that guards take without pay and head office staff take from their yearly credits. */
export const CREDITED_LEAVE_TYPES = ['VACATION', 'SICK'] as const satisfies readonly LeaveType[];
export const isCreditedLeave = (type: LeaveType) => (CREDITED_LEAVE_TYPES as readonly LeaveType[]).includes(type);

const round2 = (n: number) => Math.round(n * 100) / 100;
const dayBefore = (iso: string) => new Date((day(iso) - 1) * dayMs).toISOString().slice(0, 10);

/**
 * One leave type's days in a cut-off paid from yearly credits: the year's leave before the cut-off
 * uses the credits first, and what the cut-off's leave goes beyond what is left is unpaid. The year
 * is the calendar year the cut-off starts in.
 */
export function creditedLeaveDays(
  leaves: ReadonlyArray<{ startDate: string; endDate: string; days: number }>,
  credits: number,
  from: string,
  to: string,
): { usedBefore: number; inPeriod: number; paid: number; unpaid: number } {
  const yearStart = `${from.slice(0, 4)}-01-01`;
  const sum = (a: string, b: string) => round2(leaves.reduce((n, l) => n + leaveDaysInRange(l, a, b), 0));
  const usedBefore = from > yearStart ? sum(yearStart, dayBefore(from)) : 0;
  const inPeriod = sum(from, to);
  const paid = round2(Math.min(inPeriod, Math.max(0, credits - usedBefore)));
  return { usedBefore, inPeriod, paid, unpaid: round2(inPeriod - paid) };
}
