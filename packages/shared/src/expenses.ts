import { z } from 'zod';
import { IsoDate, MoneyString } from './employees.js';

export const ExpenseStatus = z.enum(['FILED', 'APPROVED', 'REJECTED', 'PAID']);
export type ExpenseStatus = z.infer<typeof ExpenseStatus>;

export const EXPENSE_STATUS_LABELS: Record<ExpenseStatus, string> = {
  FILED: 'Filed',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PAID: 'Paid',
};

/** Suggested categories; any text is accepted. */
export const EXPENSE_CATEGORIES = ['Transportation', 'Meals', 'Uniform and equipment', 'Medical', 'Communication', 'Other'];

export const ExpenseInput = z.object({
  employeeId: z.number().int().positive(),
  /** The cut-off whose payroll reimburses it. */
  periodId: z.number().int().positive(),
  category: z.string().trim().min(1, 'Required').max(60),
  description: z.string().trim().min(1, 'Required').max(300),
  amount: MoneyString.refine((v) => Number(v) > 0, 'Enter an amount above 0'),
  expenseDate: IsoDate,
});
export type ExpenseInput = z.input<typeof ExpenseInput>;

/** Receipt files accepted as expense attachments. */
/** Images a payment's proof can be uploaded as (a deposit slip, a check), with their file extensions. */
export const PAYMENT_IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

export const RECEIPT_TYPES: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};
