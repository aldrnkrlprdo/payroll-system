import { z } from 'zod';
import { IsoDate, MoneyString } from './employees.js';
import { AllowanceBasis, AllowanceKind, type AllowanceSetting } from './settings.js';

/**
 * How an employee's allowance works with the allowances in Settings: ADD pays one of the
 * employee's own; OVERRIDE pays it in place of the Settings allowance of the same name, whether
 * or not that one applies to the employee; EXCLUDE leaves that Settings allowance out of their pay.
 */
export const EmployeeAllowanceMode = z.enum(['ADD', 'OVERRIDE', 'EXCLUDE']);
export type EmployeeAllowanceMode = z.infer<typeof EmployeeAllowanceMode>;

export const EMPLOYEE_ALLOWANCE_MODE_LABELS: Record<EmployeeAllowanceMode, string> = {
  ADD: 'Own allowance',
  OVERRIDE: 'Overrides Settings',
  EXCLUDE: 'Not paid',
};

/**
 * The government deductions an employee's record can override (a fixed amount per cut-off) or leave
 * out, by the name their rows have, and their key in payroll.
 */
export const STATUTORY_DEDUCTION_NAMES = { sss: 'SSS', philhealth: 'PhilHealth', pagibig: 'Pag-IBIG' } as const;
export type StatutoryKey = keyof typeof STATUTORY_DEDUCTION_NAMES;

/** The government deduction a name is, e.g. "pag-ibig" → pagibig; undefined for any other. */
export function statutoryKeyOf(name: string): StatutoryKey | undefined {
  const n = name.trim().toLowerCase();
  return (Object.keys(STATUTORY_DEDUCTION_NAMES) as StatutoryKey[]).find((k) => STATUTORY_DEDUCTION_NAMES[k].toLowerCase() === n);
}

/** An allowance or deduction of one employee's, paid in the cut-offs between its From and Until dates. */
export const EmployeeAllowanceInput = z
  .object({
    mode: EmployeeAllowanceMode,
    /** For OVERRIDE and EXCLUDE, the name of the allowance in Settings. */
    name: z.string().trim().min(1, 'Required').max(60),
    kind: AllowanceKind,
    /** Not asked for EXCLUDE. */
    amount: MoneyString.nullable().optional(),
    basis: AllowanceBasis.nullable().optional(),
    taxable: z.boolean().default(false),
    startDate: IsoDate,
    endDate: IsoDate.nullable().optional().or(z.literal('').transform(() => null)),
    notes: z
      .string()
      .trim()
      .max(200)
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
  })
  .superRefine((a, ctx) => {
    if (a.mode !== 'EXCLUDE') {
      if (!a.amount || !(Number(a.amount) > 0)) ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Enter an amount above 0' });
      if (!a.basis) ctx.addIssue({ code: 'custom', path: ['basis'], message: 'Select how it is paid' });
    }
    if (a.endDate && a.endDate < a.startDate) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'Before the From Date' });
    // SSS, PhilHealth and Pag-IBIG: overridden per cut-off, or not deducted.
    if (statutoryKeyOf(a.name)) {
      if (a.mode === 'ADD') ctx.addIssue({ code: 'custom', path: ['name'], message: 'A government deduction: override it or leave it out instead' });
      else if (a.kind !== 'DEDUCTION') ctx.addIssue({ code: 'custom', path: ['kind'], message: 'A government deduction is a deduction' });
      else if (a.mode === 'OVERRIDE' && a.basis !== 'PER_CUTOFF') ctx.addIssue({ code: 'custom', path: ['basis'], message: 'Per cut-off only' });
    }
  })
  // Only what the mode uses is kept: a Settings allowance left out has no amount of its own.
  .transform((a) => (a.mode === 'EXCLUDE' ? { ...a, amount: null, basis: null, taxable: false } : { ...a, taxable: a.kind === 'EARNING' && a.taxable }));
export type EmployeeAllowanceInput = z.input<typeof EmployeeAllowanceInput>;

/** An employee's allowance as payroll reads it: one in force in the cut-off. */
export interface OwnAllowance {
  mode: EmployeeAllowanceMode;
  name: string;
  kind: AllowanceKind;
  amount: string | null;
  basis: AllowanceBasis | null;
  taxable: boolean;
}

/**
 * The allowances an employee is paid, in Settings order then their own: a Settings allowance that
 * applies to them, unless they have one of the same name, which overrides it (paid whether or not
 * the Settings one applies) or leaves it out. An override of a per-day detachment allowance still
 * counts only the days at its detachments. `own` has one entry per name.
 */
export function allowancesFor(settings: readonly AllowanceSetting[], own: readonly OwnAllowance[], applies: (a: AllowanceSetting) => boolean): AllowanceSetting[] {
  const mine = new Map(own.map((o) => [o.name.toLowerCase(), o]));
  const asSetting = (o: OwnAllowance, base?: AllowanceSetting): AllowanceSetting => ({
    name: base?.name ?? o.name,
    kind: o.kind,
    amount: o.amount ?? '0.00',
    basis: o.basis ?? 'PER_CUTOFF',
    taxable: o.kind === 'EARNING' && o.taxable,
    appliesTo: base?.appliesTo === 'DETACHMENTS' ? 'DETACHMENTS' : 'ALL',
    ids: base?.appliesTo === 'DETACHMENTS' ? base.ids : [],
    // An employee's own amount is fixed; an override keeps whether the deduction is before tax.
    method: 'FIXED',
    percentOf: 'GROSS',
    beforeTax: o.kind === 'DEDUCTION' && (base?.beforeTax ?? false),
  });
  const paid: AllowanceSetting[] = [];
  for (const a of settings) {
    const o = mine.get(a.name.toLowerCase());
    mine.delete(a.name.toLowerCase());
    if (o) {
      if (o.mode !== 'EXCLUDE') paid.push(asSetting(o, a));
    } else if (applies(a)) {
      paid.push(a);
    }
  }
  // Their own allowances, and overrides of allowances since taken off Settings.
  for (const o of mine.values()) if (o.mode !== 'EXCLUDE') paid.push(asSetting(o));
  return paid;
}

/** Whether an allowance dated from `startDate` to `endDate` (null: ongoing) is in force at any time from `from` to `to`. */
export const allowanceInForce = (a: { startDate: string; endDate: string | null }, from: string, to: string) =>
  a.startDate <= to && (a.endDate === null || a.endDate >= from);
