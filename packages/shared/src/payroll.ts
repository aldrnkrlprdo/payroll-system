import { z } from 'zod';
import { MoneyString } from './employees.js';
import type { AllowanceBasis, AllowanceKind, DeductionBase } from './settings.js';

/** An allowance paid or deduction taken on a payroll line, as set in Settings when computed. */
export interface AllowanceLine {
  name: string;
  kind: AllowanceKind;
  basis: AllowanceBasis;
  /** The amount per cut-off or per day, or the days' pay a year. */
  rate: string;
  /** Days worked it was paid for, on a per-day allowance. */
  days: string | null;
  /** Days absent (AWOL, sick or vacation leave) it was reduced for, on a per-cut-off-less-absences allowance. */
  absences?: string;
  taxable: boolean;
  amount: string;
  /** A deduction taken as a percentage (`rate` is the percent) of basic or gross pay. */
  percentOf?: DeductionBase;
  /** A deduction taken before withholding tax. */
  beforeTax?: boolean;
}

export const isDeductionLine = (a: AllowanceLine) => a.kind === 'DEDUCTION';
export const isNonTaxableAllowance = (a: AllowanceLine) => a.kind === 'EARNING' && !a.taxable;

/** How payslips name an allowance or deduction, e.g. "Rice allowance (non-taxable)". */
export const allowanceLabel = (a: AllowanceLine) => (isNonTaxableAllowance(a) ? `${a.name} (non-taxable)` : a.name);

/**
 * A payroll line's allowances and deductions. Payrolls computed before they moved to Settings only
 * kept totals: their SIL, allowance and cash bond columns, named as payroll paid them then.
 */
export function lineAllowances(
  allowances: readonly AllowanceLine[] | undefined,
  totals: { silIncentive: string; allowance: string; otherDeductions: string },
): readonly AllowanceLine[] {
  if (allowances) return allowances;
  const total = (name: string, kind: AllowanceKind, amount: string): AllowanceLine[] =>
    Number(amount) ? [{ name, kind, basis: 'PER_CUTOFF', rate: amount, days: null, taxable: kind === 'EARNING', amount }] : [];
  return [
    ...total('Service incentive leave', 'EARNING', totals.silIncentive),
    ...total('Allowance', 'EARNING', totals.allowance),
    ...total('Cash bond', 'DEDUCTION', totals.otherDeductions),
  ];
}

/** A one-off correction to an employee's pay in a cut-off, e.g. an underpayment found after a period was finalized. */
export const AdjustmentInput = z.object({
  employeeId: z.number().int().positive(),
  periodId: z.number().int().positive(),
  /** The finalized period being corrected, if any. */
  sourcePeriodId: z.number().int().positive().nullable().optional(),
  description: z.string().trim().min(1, 'Required').max(200),
  /** Positive adds to net pay; negative deducts. */
  amount: MoneyString.refine((v) => Number(v) !== 0, 'Enter a non-zero amount'),
});
export type AdjustmentInput = z.input<typeof AdjustmentInput>;

export const PayrollRunStatus = z.enum(['DRAFT', 'FINAL']);
export type PayrollRunStatus = z.infer<typeof PayrollRunStatus>;
