import { z } from 'zod';
import { IsoDate } from './employees.js';

/** Open → Locked → Finalized. Locked may be reopened by an admin; Finalized is immutable. */
export const PeriodStatus = z.enum(['OPEN', 'LOCKED', 'FINALIZED']);
export type PeriodStatus = z.infer<typeof PeriodStatus>;

const ALLOWED_TRANSITIONS: Record<PeriodStatus, readonly PeriodStatus[]> = {
  OPEN: ['LOCKED'],
  LOCKED: ['OPEN', 'FINALIZED'],
  FINALIZED: [],
};

export function canTransitionPeriod(from: PeriodStatus, to: PeriodStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** DTR uploads, edits, and expense filings are only allowed while the period is open. */
export function periodAcceptsInputs(status: PeriodStatus): boolean {
  return status === 'OPEN';
}

/** The two semi-monthly cut-offs: FIRST is the 1st–15th, SECOND the 16th to month end. */
export const PeriodHalf = z.enum(['FIRST', 'SECOND']);
export type PeriodHalf = z.infer<typeof PeriodHalf>;

export const PERIOD_HALF_LABELS: Record<PeriodHalf, string> = { FIRST: '1st–15th', SECOND: '16th–end' };

export const PeriodInput = z.object({
  /** "YYYY-MM" */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Select the month'),
  half: PeriodHalf,
  payDate: IsoDate,
});
export type PeriodInput = z.input<typeof PeriodInput>;

/** A period's month and half fix its code and dates, so only the pay date can change. */
export const PeriodUpdateInput = PeriodInput.pick({ payDate: true });
export type PeriodUpdateInput = z.input<typeof PeriodUpdateInput>;

/** Code and dates of a cut-off, e.g. ("2026-08", "SECOND") → 2026-08-B, 2026-08-16 to 2026-08-31. */
export function cutoffDates(month: string, half: PeriodHalf): { code: string; startDate: string; endDate: string } {
  const [year, mon] = month.split('-').map(Number) as [number, number];
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const day = (d: number) => `${month}-${String(d).padStart(2, '0')}`;
  return half === 'FIRST'
    ? { code: `${month}-A`, startDate: day(1), endDate: day(15) }
    : { code: `${month}-B`, startDate: day(16), endDate: day(lastDay) };
}
