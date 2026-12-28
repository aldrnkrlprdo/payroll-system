import { z } from 'zod';
import { HourCategory } from './hours.js';
import { IsoDate, MoneyString } from './employees.js';

export const ClientInput = z.object({
  code: z.string().trim().min(1, 'Required').max(20).toUpperCase(),
  name: z.string().trim().min(1, 'Required').max(150),
  address: z.string().trim().max(300).nullable().optional(),
  tin: z.string().trim().max(20).nullable().optional(),
  vatRegistered: z.boolean().default(true),
  /** Days after the statement date that payment is due. Drives collection aging. */
  paymentTermsDays: z.number().int().min(0).max(180).default(30),
  isActive: z.boolean().default(true),
});
export type ClientInput = z.input<typeof ClientInput>;

/** A time of day as "HH:mm", 24-hour. */
export const ClockTime =z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time such as 06:00');

/** The night shift of a detachment: 12 hours after its shift, e.g. 06:00 → 18:00. */
export function nightShiftAfter(start: string): string {
  const [h, m] = start.split(':').map(Number) as [number, number];
  return `${String((h + 12) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** A post or branch of a client where guards are deployed (e.g. "ACME NORTH", BU code "A201"). */
export const DetachmentInput = z
  .object({
  name: z.string().trim().min(1, 'Required').max(120),
  buCode: z.string().trim().max(30).nullable().optional(),
  /**
   * When the detachment's shift (its shift code in Settings) starts. A DTR's Day shift starts then and
   * its Night shift 12 hours later; a day's RG and OT hours are counted from there.
   */
  dayShiftStart: ClockTime.default('06:00'),
  /**
   * The DTR comes as Zen Hours (hours per category for the cut-off, as on the client's billing
   * summary) instead of the OIC/SIC DTR Summary. Picks the DTR template and the review view.
   */
  zenHours: z.boolean().default(false),
  isActive: z.boolean().default(true),
  /** Users who can approve DTR: the primary approver of the detachment's DTR, and secondary ones standing in when the primary is away. */
  primaryApproverId: z.number({ error: 'Select the primary approver' }).int().positive(),
  secondaryApproverIds: z.array(z.number().int().positive()).max(20).default([]),
  /**
   * Approver and Billing users who upload the detachment's DTR: DTR Upload for this detachment only.
   * Left out (the detachments bulk upload), the uploaders stay as they are.
   */
  dtrUploaderIds: z.array(z.number().int().positive()).max(20).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.secondaryApproverIds.includes(d.primaryApproverId)) ctx.addIssue({ code: 'custom', path: ['secondaryApproverIds'], message: 'The primary approver is already in' });
    // Whoever uploads a detachment's DTR doesn't approve it: another approver does.
    if (d.dtrUploaderIds?.some((id) => id === d.primaryApproverId || d.secondaryApproverIds.includes(id))) {
      ctx.addIssue({ code: 'custom', path: ['dtrUploaderIds'], message: "An approver of this detachment can't also upload its DTR" });
    }
  })
  .transform((d) => ({
    ...d,
    nightShiftStart: nightShiftAfter(d.dayShiftStart),
    secondaryApproverIds: [...new Set(d.secondaryApproverIds)],
    dtrUploaderIds: d.dtrUploaderIds && [...new Set(d.dtrUploaderIds)],
  }));
export type DetachmentInput = z.input<typeof DetachmentInput>;

/** Hourly billing rate for one hour category: wage portion plus agency fee. */
export const BillingRateInput = z.object({
  detachmentId: z.number().int().positive().nullable().optional(),
  positionId: z.number().int().positive().nullable().optional(),
  category: HourCategory,
  wageRate: MoneyString,
  agencyFeeRate: MoneyString,
  effectiveFrom: IsoDate,
});
export type BillingRateInput = z.input<typeof BillingRateInput>;

/** Corrections to a billing rate. Its detachment, position and category stay, as they pick the rate it follows. */
export const BillingRateUpdateInput = BillingRateInput.pick({ wageRate: true, agencyFeeRate: true, effectiveFrom: true });
export type BillingRateUpdateInput = z.input<typeof BillingRateUpdateInput>;

/** What an add-on rate changes on a billing statement: a column group of the client's billing template. */
export const AddOnAppliesTo = z.enum(['RENDERED_HOURS', 'CONFIRMED_HOURS', 'HOURLY_RATE', 'AMOUNT']);
export type AddOnAppliesTo = z.infer<typeof AddOnAppliesTo>;
export const ADD_ON_APPLIES_TO_LABELS: Record<AddOnAppliesTo, string> = {
  RENDERED_HOURS: 'Total rendered hours',
  CONFIRMED_HOURS: 'Total confirmed hours',
  HOURLY_RATE: 'Hourly rate',
  AMOUNT: 'Amount',
};

export const AddOnType = z.enum(['DEDUCTION', 'ADD']);
export type AddOnType = z.infer<typeof AddOnType>;
export const ADD_ON_TYPE_LABELS: Record<AddOnType, string> = { DEDUCTION: 'Deduction', ADD: 'Add' };

/** A percent above 0 and up to 100, with up to 2 decimals, e.g. "7". */
const PercentString = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, 'Enter a percent above 0 and up to 100, e.g. 7')
  .refine((v) => Number(v) > 0 && Number(v) <= 100, 'Enter a percent above 0 and up to 100, e.g. 7');

/** A client's contract term that changes its bill, e.g. a 7% discount on total confirmed hours. */
export const AddOnRateInput = z.object({
  detachmentId: z.number().int().positive().nullable().optional(),
  name: z.string().trim().min(1, 'Required').max(80),
  appliesTo: AddOnAppliesTo,
  type: AddOnType,
  percent: PercentString,
  effectiveFrom: IsoDate,
  isActive: z.boolean().default(true),
});
export type AddOnRateInput = z.input<typeof AddOnRateInput>;

/** Corrections to an add-on rate. What it applies to stays; its detachment can change. */
export const AddOnRateUpdateInput = AddOnRateInput.pick({ detachmentId: true, name: true, type: true, percent: true, effectiveFrom: true, isActive: true });
export type AddOnRateUpdateInput = z.input<typeof AddOnRateUpdateInput>;

/** An add-on rate as a statement applied it; `amount` is its signed effect in pesos, e.g. "-466.98". */
export interface StatementAddOn {
  name: string;
  appliesTo: AddOnAppliesTo;
  type: AddOnType;
  percent: string;
  amount: string;
}
