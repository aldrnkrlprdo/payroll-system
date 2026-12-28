import { z } from 'zod';
import { IsoDate, MoneyString } from './employees.js';

export const StatementStatus = z.enum(['DRAFT', 'ISSUED', 'VOID']);
export type StatementStatus = z.infer<typeof StatementStatus>;
export const STATEMENT_STATUS_LABELS: Record<StatementStatus, string> = { DRAFT: 'Draft', ISSUED: 'Issued', VOID: 'Void' };

const Hours = z
  .string()
  .trim()
  .regex(/^\d{1,4}(\.\d{1,2})?$/, 'Enter hours with up to 2 decimals');

/** Changes to a draft statement: the confirmation factor, per-line confirmed hours, and a statement adjustment. */
export const StatementUpdateInput = z.object({
  /** Sets every line's confirmed hours to rendered × factor, e.g. 0.93. Applied before `lines`. */
  confirmedFactor: z
    .string()
    .trim()
    .regex(/^(0(\.\d{1,4})?|1(\.0{1,4})?)$/, 'Enter a factor between 0 and 1, e.g. 0.93')
    .optional(),
  lines: z.array(z.object({ id: z.number().int().positive(), confirmedHours: Hours })).max(5000).optional(),
  adjustments: MoneyString.optional(),
});
export type StatementUpdateInput = z.input<typeof StatementUpdateInput>;

export const IssueInput = z.object({ statementDate: IsoDate });
export type IssueInput = z.input<typeof IssueInput>;

export const PaymentMethod = z.enum(['CHECK', 'BANK_TRANSFER', 'CASH', 'OTHER']);
export type PaymentMethod = z.infer<typeof PaymentMethod>;
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CHECK: 'Check',
  BANK_TRANSFER: 'Bank transfer',
  CASH: 'Cash',
  OTHER: 'Other',
};

/** A detachment's (store's) payment, applied to one or more of its issued statements (partial payments allowed). */
export const PaymentInput = z
  .object({
    detachmentId: z.number().int().positive(),
    receivedDate: IsoDate,
    amount: MoneyString.refine((v) => Number(v) > 0, 'Enter an amount above 0'),
    method: PaymentMethod,
    referenceNo: z.string().trim().max(60).optional(),
    notes: z.string().trim().max(300).optional(),
    allocations: z
      .array(z.object({ statementId: z.number().int().positive(), amount: MoneyString.refine((v) => Number(v) > 0, 'Above 0') }))
      .min(1, 'Apply the payment to at least one statement'),
  })
  .refine((p) => allocatedCents(p.allocations) <= Math.round(Number(p.amount) * 100), {
    path: ['allocations'],
    message: 'More is applied than was received',
  });
export type PaymentInput = z.input<typeof PaymentInput>;

/** Corrections to a recorded payment. Where it is applied stays; delete and record it again to change that. */
export const PaymentUpdateInput = z.object({
  receivedDate: IsoDate,
  amount: MoneyString.refine((v) => Number(v) > 0, 'Enter an amount above 0'),
  method: PaymentMethod,
  referenceNo: z.string().trim().max(60).optional(),
  notes: z.string().trim().max(300).optional(),
});
export type PaymentUpdateInput = z.input<typeof PaymentUpdateInput>;

function allocatedCents(allocations: ReadonlyArray<{ amount: string }>): number {
  return allocations.reduce((n, a) => n + Math.round(Number(a.amount) * 100), 0);
}

export const AgingBucket = z.enum(['CURRENT', 'D1_30', 'D31_60', 'D61_90', 'D90_PLUS']);
export type AgingBucket = z.infer<typeof AgingBucket>;
export const AGING_BUCKET_LABELS: Record<AgingBucket, string> = {
  CURRENT: 'Current',
  D1_30: '1–30 days',
  D31_60: '31–60 days',
  D61_90: '61–90 days',
  D90_PLUS: 'Over 90 days',
};

/** Days past the due date (0 or less is not yet due). */
export function daysPastDue(dueDate: string, asOf: string): number {
  return Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000);
}

export function agingBucket(days: number): AgingBucket {
  if (days <= 0) return 'CURRENT';
  if (days <= 30) return 'D1_30';
  if (days <= 60) return 'D31_60';
  if (days <= 90) return 'D61_90';
  return 'D90_PLUS';
}

export const CollectionStatus = z.enum(['UNPAID', 'PARTIAL', 'PAID', 'OVERDUE']);
export type CollectionStatus = z.infer<typeof CollectionStatus>;
export const COLLECTION_STATUS_LABELS: Record<CollectionStatus, string> = {
  UNPAID: 'Unpaid',
  PARTIAL: 'Partly paid',
  PAID: 'Paid',
  OVERDUE: 'Overdue',
};

/** Paid when nothing is left; otherwise overdue once past due, else partly paid or unpaid. */
export function collectionStatus(totalCents: number, paidCents: number, days: number): CollectionStatus {
  if (paidCents >= totalCents) return 'PAID';
  if (days > 0) return 'OVERDUE';
  return paidCents > 0 ? 'PARTIAL' : 'UNPAID';
}
