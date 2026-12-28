import { z } from 'zod';
import { IsoDate, MoneyString } from './employees.js';

/** A rate as a decimal string with up to 4 places, e.g. "0.05". */
const Rate = z
  .string()
  .trim()
  .regex(/^(0(\.\d{1,4})?|1(\.0{1,4})?)$/, 'Enter a rate between 0 and 1, e.g. 0.05');

export const PhilhealthRateInput = z.object({
  effectiveFrom: IsoDate,
  premiumRate: Rate,
  eeShare: Rate,
  floor: MoneyString,
  ceiling: MoneyString,
});
export type PhilhealthRateInput = z.input<typeof PhilhealthRateInput>;

export const PagibigRateInput = z.object({
  effectiveFrom: IsoDate,
  lowThreshold: MoneyString,
  eeRateLow: Rate,
  eeRateHigh: Rate,
  erRate: Rate,
  maxFundSalary: MoneyString,
});
export type PagibigRateInput = z.input<typeof PagibigRateInput>;

/** A new minimum wage, added to each detachment picked: each keeps its own wage history. */
export const MinimumWageInput = z.object({
  detachmentIds: z.array(z.number().int().positive()).min(1, 'Select at least one detachment').max(500),
  dailyRate: MoneyString,
  wageOrder: z.string().trim().max(50).optional(),
  effectiveFrom: IsoDate,
});
export type MinimumWageInput = z.input<typeof MinimumWageInput>;

/** Corrections to one detachment's minimum wage. Its detachment stays. */
export const MinimumWageUpdateInput = MinimumWageInput.omit({ detachmentIds: true });
export type MinimumWageUpdateInput = z.input<typeof MinimumWageUpdateInput>;

export const HolidayType = z.enum(['REGULAR', 'SPECIAL']);
export type HolidayType = z.infer<typeof HolidayType>;
export const HOLIDAY_TYPE_LABELS: Record<HolidayType, string> = { REGULAR: 'Regular holiday', SPECIAL: 'Special non-working day' };

export const HolidayInput = z.object({
  date: IsoDate,
  name: z.string().trim().min(1, 'Required').max(120),
  type: HolidayType,
  /** None for a national holiday; the detachments that observe a local (provincial/city) one. */
  detachmentIds: z.array(z.number().int().positive()).max(500).default([]),
});
export type HolidayInput = z.input<typeof HolidayInput>;
