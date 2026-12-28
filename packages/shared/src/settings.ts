import { z } from 'zod';
import { ClockTime } from './clients.js';
import { bocAccountProblem, bocAccountDigits } from './bankfile.js';
import { LeaveType } from './attendance.js';
import { GovAgency, MoneyString } from './employees.js';

/** Rate between 0 and 1 as a decimal string, e.g. "0.12". */
const RateString = z
  .string()
  .trim()
  .regex(/^(0(\.\d{1,4})?|1(\.0{1,4})?)$/, 'Enter a rate between 0 and 1, e.g. 0.12');

/** A list refinement that flags each item whose key is already earlier in the list. */
function uniqueBy<T>(key: (item: T) => string, field: string) {
  return (list: T[], ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    list.forEach((item, i) => {
      const k = key(item);
      if (seen.has(k)) ctx.addIssue({ code: 'custom', path: [i, field], message: 'Already in the list' });
      seen.add(k);
    });
  };
}
const byName = (x: { name: string }) => x.name.trim().toLowerCase();

export const CompanySettings = z.object({
  name: z.string().trim().min(1, 'Required').max(150),
  typeOfBusiness: z.string().trim().max(100).default(''),
  address: z.string().trim().max(300).default(''),
  tin: z.string().trim().max(30).default(''),
});

/** Whether a deduction is a fixed amount or a percentage of pay. */
export const DeductionMethod = z.enum(['FIXED', 'PERCENT']);
export type DeductionMethod = z.infer<typeof DeductionMethod>;

export const DEDUCTION_METHOD_LABELS: Record<DeductionMethod, string> = {
  FIXED: 'Fixed amount',
  PERCENT: 'Percentage',
};

/** What a percentage deduction is taken of: basic pay (with leave pay), or gross pay (all earnings). */
export const DeductionBase = z.enum(['BASIC', 'GROSS']);
export type DeductionBase = z.infer<typeof DeductionBase>;

export const DEDUCTION_BASE_LABELS: Record<DeductionBase, string> = {
  BASIC: 'Basic pay',
  GROSS: 'Gross pay',
};

const PERCENT = /^\d{1,3}(\.\d{1,4})?$/;
const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;

/** A blank share is none; otherwise a percent (e.g. "5" = 5%) or an amount, by the method. */
function shareProblem(v: string, method: DeductionMethod): string | null {
  if (v === '') return null;
  if (method === 'PERCENT') return PERCENT.test(v) && Number(v) <= 100 ? null : 'Enter a percent up to 100, e.g. 4.5';
  return AMOUNT.test(v) ? null : 'Enter an amount with up to 2 decimals';
}

const statutoryShape = {
  /** Off: neither share is computed. */
  enabled: z.boolean(),
  method: DeductionMethod,
  percentOf: DeductionBase,
  /** Employee's share deducted from pay, per cut-off: a percent or an amount by `method`. */
  employee: z.string().trim().max(14),
  /** Employer's share paid on top of pay, per cut-off, the same way. */
  employer: z.string().trim().max(14),
  /** Employee's share taken before withholding tax, so it lowers taxable income (as the law has it). */
  beforeTax: z.boolean(),
};

function checkShares(d: { method: DeductionMethod; employee: string; employer: string }, ctx: z.RefinementCtx) {
  for (const field of ['employee', 'employer'] as const) {
    const problem = shareProblem(d[field], d.method);
    if (problem) ctx.addIssue({ code: 'custom', path: [field], message: problem });
  }
}

/**
 * A government contribution payroll deducts: each cut-off, the employee's share is taken off pay
 * and the employer's share booked on top of it, as a percentage of basic or gross pay or as fixed
 * amounts. One turned off is not computed at all.
 */
export const StatutoryDeduction = z.object(statutoryShape).superRefine(checkShares);
export type StatutoryDeduction = z.infer<typeof StatutoryDeduction>;

/** SSS also has the employer's Employees' Compensation (EC), a fixed amount per cut-off. */
export const SssDeduction = z
  .object({ ...statutoryShape, ec: z.string().trim().max(14) })
  .superRefine((d, ctx) => {
    checkShares(d, ctx);
    if (d.ec !== '' && !AMOUNT.test(d.ec)) ctx.addIssue({ code: 'custom', path: ['ec'], message: 'Enter an amount with up to 2 decimals' });
  });
export type SssDeduction = z.infer<typeof SssDeduction>;

export const StatutorySettings = z.object({
  sss: SssDeduction,
  philhealth: StatutoryDeduction,
  pagibig: StatutoryDeduction,
});
export type StatutorySettings = z.infer<typeof StatutorySettings>;

/** SSS 5% + 10% of basic and EC 5.00, PhilHealth 2.5% + 2.5%, Pag-IBIG 100.00 + 100.00 a cut-off, before tax. */
export const STATUTORY_DEFAULTS: StatutorySettings = {
  sss: { enabled: true, method: 'PERCENT', percentOf: 'BASIC', employee: '5', employer: '10', ec: '5.00', beforeTax: true },
  philhealth: { enabled: true, method: 'PERCENT', percentOf: 'BASIC', employee: '2.5', employer: '2.5', beforeTax: true },
  pagibig: { enabled: true, method: 'FIXED', percentOf: 'BASIC', employee: '100.00', employer: '100.00', beforeTax: true },
};

/** A share in pesos for a cut-off: a percent of the base, or the amount itself; blank is none. */
export function shareAmount(value: string, method: DeductionMethod, base: number): number {
  const n = Number(value || 0);
  return Math.round((method === 'PERCENT' ? (base * n) / 100 : n) * 100) / 100;
}

/** The company's Bank of Commerce payroll account, for the payroll upload file. Blank until set up. */
export const BankSettings = z.object({
  /** Payroll company code the BOC branch assigned, 4 digits. */
  bocCompanyCode: z
    .string()
    .trim()
    .regex(/^(\d{4})?$/, 'Enter the 4-digit company code')
    .default(''),
  /** The company's mother (debit) account the payroll is taken from. */
  bocMotherAccount: z
    .string()
    .trim()
    .transform(bocAccountDigits)
    .refine((a) => !a || !bocAccountProblem(a), 'Enter the 12-digit BOC savings or current account')
    .default(''),
});

export const PayrollSettings = z.object({
  hoursPerDay: z.number().int().min(1).max(12),
  /** Divides a days'-pay-a-year allowance, e.g. SIL, into cut-offs. */
  cutoffsPerYear: z.number().int().min(12).max(52),
  firstCutoffEndDay: z.number().int().min(1).max(28),
  /** Head office staff's vacation and sick leave credits a year (each employee's own, if set, instead). */
  vlCreditsPerYear: z.number().min(0).max(60).default(5),
  slCreditsPerYear: z.number().min(0).max(60).default(5),
  /** Days a month the officers are paid, e.g. 26 → 13 days per semi-monthly cut-off, instead of by DTR. (Named for head office staff, who were paid this way before.) */
  headOfficeDaysPerMonth: z.number().min(1).max(31).default(26),
  /**
   * Employee numbers of the officers (e.g. the owners), in any format: "1" matches "00001". While
   * Active they need no DTR and are paid the officers' days a month.
   */
  officerEmployeeNos: z.array(z.string().trim().min(1).max(30)).max(50).default([]),
  /**
   * The positions whose employees are contractual: no SSS, PhilHealth, Pag-IBIG or withholding tax
   * deducted but those ticked on the employee. Never saved, it is the Contractual position.
   */
  contractualPositionIds: z.array(z.number().int().positive()).max(100).default([]),
});

/** Cut-offs a year by pay frequency. */
const CUTOFFS_A_YEAR = { SEMI_MONTHLY: 24, MONTHLY: 12, WEEKLY: 52 } as const;

/** Days paid per cut-off for a number of days a month, e.g. 26 a month → 13 per semi-monthly cut-off. */
export function daysPerCutoff(daysPerMonth: number, payFrequency: keyof typeof CUTOFFS_A_YEAR): number {
  return Math.round(((daysPerMonth * 12) / CUTOFFS_A_YEAR[payFrequency]) * 100) / 100;
}

/** What a billing deduction's rate is taken of. */
export const BillingDeductionBase = z.enum(['AGENCY_FEE', 'WAGES', 'WAGES_AND_FEE']);
export type BillingDeductionBase = z.infer<typeof BillingDeductionBase>;

export const BILLING_DEDUCTION_BASE_LABELS: Record<BillingDeductionBase, string> = {
  AGENCY_FEE: 'Agency fee',
  WAGES: 'Wages',
  WAGES_AND_FEE: 'Wages + agency fee',
};

/** A deduction taken off every billing statement, e.g. "2% EWT" = 0.02 of the agency fee. */
export const BillingDeduction = z.object({
  name: z.string().trim().min(1, 'Required').max(60),
  rate: RateString,
  base: BillingDeductionBase,
});
export type BillingDeduction = z.infer<typeof BillingDeduction>;

export const BillingSettings = z.object({
  /** VAT charged on the agency fee. */
  vatRate: RateString,
  statementPrefix: z.string().trim().min(1).max(10).default('SOA'),
  deductions: z
    .array(BillingDeduction)
    .max(20)
    .default([])
    .superRefine(uniqueBy(byName, 'name')),
});

/**
 * A shift guards work, e.g. 06:00 to 18:00. Its number is its place in the list. An unpaid break is
 * left out of its hours: 09:00 to 18:00 with a 60-minute break pays 8 hours.
 */
export const ShiftSetting = z
  .object({
    /** Optional short code for the shift, e.g. "D1". */
    code: z.string().trim().max(20, 'Up to 20 characters').optional(),
    start: ClockTime,
    end: ClockTime,
    breakMinutes: z.number().int('Whole minutes').min(0, 'Not below 0').max(240, 'Up to 240 minutes').default(0),
  })
  .refine((s) => s.start !== s.end, { path: ['end'], message: 'Same as the start' })
  .refine((s) => s.breakMinutes < shiftMinutes(s), { path: ['breakMinutes'], message: 'As long as the shift' });
export type ShiftSetting = z.infer<typeof ShiftSetting>;

const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** How long a shift is, 09:00-18:00 → 540; one ending at or before its start ends the next day. */
const shiftMinutes = (s: { start: string; end: string }) => (minutesOf(s.end) - minutesOf(s.start) + 1440) % 1440 || 1440;

/** The hours a shift pays, its length less the break: 09:00-18:00 with a 60-minute break → 8. */
export const shiftPaidHours = (s: ShiftSetting) => (shiftMinutes(s) - s.breakMinutes) / 60;

/** Unpaid break of each shift that has one, keyed "HH:mm-HH:mm". */
export function shiftBreaks(shifts: readonly ShiftSetting[]): Map<string, number> {
  return new Map(shifts.filter((s) => s.breakMinutes > 0).map((s) => [`${s.start}-${s.end}`, s.breakMinutes]));
}
const clock24 = (m: number) => {
  const x = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
};

/** "18:15" → "6:15 PM". */
export function clock12(t: string): string {
  const m = minutesOf(t);
  const h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** A shift as the DTR template offers it and an upload reads it back, e.g. "6:00 AM - 6:00 PM". */
export const shiftLabel = (s: Pick<ShiftSetting, 'start' | 'end'>) => `${clock12(s.start)} - ${clock12(s.end)}`;

/** A shift as the DTR template lists it: with its code first when it has one, e.g. "D1 (6:00 AM - 6:00 PM)". */
export const shiftChoice = (s: Pick<ShiftSetting, 'code' | 'start' | 'end'>) => (s.code ? `${s.code} (${shiftLabel(s)})` : shiftLabel(s));

/** The shifts that have a code, keyed by the code in lowercase, so an upload can name a shift by it. */
export function shiftCodes(shifts: readonly ShiftSetting[]): Map<string, { start: string; end: string }> {
  return new Map(shifts.filter((s) => s.code).map((s) => [s.code!.toLowerCase(), { start: s.start, end: s.end }]));
}

/**
 * Shifts as long as `first`, starting every `everyMinutes` from its start up to `lastStart`, e.g.
 * 06:00-18:00 every 15 minutes up to 12:00 → 06:00-18:00, 06:15-18:15, …, 12:00-00:00 (25 shifts).
 */
export function shiftRange(first: Pick<ShiftSetting, 'start' | 'end'> & { breakMinutes?: number }, everyMinutes: number, lastStart: string): ShiftSetting[] {
  if (!(everyMinutes >= 1)) return [];
  const from = minutesOf(first.start);
  const length = (minutesOf(first.end) - from + 1440) % 1440;
  const span = (minutesOf(lastStart) - from + 1440) % 1440;
  const shifts: ShiftSetting[] = [];
  for (let m = 0; m <= span; m += everyMinutes) shifts.push({ start: clock24(from + m), end: clock24(from + m + length), breakMinutes: first.breakMinutes ?? 0 });
  return shifts;
}

export const Signatory = z.object({
  name: z.string().trim().min(1, 'Required').max(100),
  position: z.string().trim().max(100),
});
export type Signatory = z.infer<typeof Signatory>;

/** A loan type offered for an agency, e.g. SSS "Salary loan". Loans keep the name they were entered with. */
export const LoanTypeSetting = z.object({
  agency: GovAgency,
  name: z.string().trim().min(1, 'Required').max(60),
});
export type LoanTypeSetting = z.infer<typeof LoanTypeSetting>;

/** Whether an allowance is added to pay, or taken off it like a cash bond. */
export const AllowanceKind = z.enum(['EARNING', 'DEDUCTION']);
export type AllowanceKind = z.infer<typeof AllowanceKind>;

export const ALLOWANCE_KIND_LABELS: Record<AllowanceKind, string> = {
  EARNING: 'Allowance',
  DEDUCTION: 'Deduction',
};

/**
 * How an allowance's amount is paid: once per cut-off, for each day worked, or as days' pay a
 * year divided into cut-offs (the amount is the days, e.g. 5 days SIL → daily rate × 5 ÷ 24), or
 * once per cut-off less a fifth of it for each day absent (AWOL, sick or vacation leave), e.g. SIL
 * 250.00 with 2 days absent → 150.00, and nothing from 5 days absent.
 */
export const AllowanceBasis = z.enum(['PER_CUTOFF', 'PER_DAY', 'DAYS_PER_YEAR', 'PER_CUTOFF_LESS_ABSENCES']);
export type AllowanceBasis = z.infer<typeof AllowanceBasis>;

export const ALLOWANCE_BASIS_LABELS: Record<AllowanceBasis, string> = {
  PER_CUTOFF: 'Per cut-off',
  PER_DAY: 'Per day worked',
  DAYS_PER_YEAR: "Days' pay a year",
  PER_CUTOFF_LESS_ABSENCES: 'Per cut-off, less absences',
};

/** Who an allowance is paid to: everyone, or only the positions, detachments or employees listed. */
export const AllowanceScope = z.enum(['ALL', 'POSITIONS', 'DETACHMENTS', 'EMPLOYEES']);
export type AllowanceScope = z.infer<typeof AllowanceScope>;

export const ALLOWANCE_SCOPE_LABELS: Record<AllowanceScope, string> = {
  ALL: 'All employees',
  POSITIONS: 'Positions',
  DETACHMENTS: 'Detachments',
  EMPLOYEES: 'Employees',
};

/**
 * An allowance added to the pay of employees paid in a cut-off, e.g. "Rice allowance" 25.00 per day
 * worked, not taxable, for the OIC and SIC positions; or a deduction taken off it, e.g. "Cash bond"
 * 50.00 per cut-off. `ids` are the positions, detachments or employees it applies to. Taxable only
 * means something for an allowance.
 */
export const AllowanceSetting = z
  .object({
    name: z.string().trim().min(1, 'Required').max(60),
    kind: AllowanceKind,
    /** The amount, or for a percentage deduction the percent, e.g. "2" = 2%. */
    amount: MoneyString.refine((v) => Number(v) > 0, 'Enter an amount above 0'),
    basis: AllowanceBasis,
    taxable: z.boolean(),
    appliesTo: AllowanceScope,
    ids: z.array(z.number().int().positive()).max(200, 'Up to 200').default([]),
    /** A deduction's: a fixed amount (taken by `basis`) or a percentage of `percentOf`, per cut-off. */
    method: DeductionMethod.default('FIXED'),
    percentOf: DeductionBase.default('GROSS'),
    /** A deduction's: taken before withholding tax, so it lowers taxable income. */
    beforeTax: z.boolean().default(false),
  })
  .refine((a) => a.appliesTo === 'ALL' || a.ids.length > 0, { path: ['ids'], message: 'Pick at least one' })
  .refine((a) => a.kind !== 'DEDUCTION' || a.method !== 'PERCENT' || Number(a.amount) <= 100, { path: ['amount'], message: 'Up to 100%' })
  // Only a deduction is a percentage or taken before tax; a percentage is taken per cut-off.
  .transform((a) =>
    a.kind === 'EARNING'
      ? { ...a, method: 'FIXED' as const, beforeTax: false }
      : { ...a, taxable: false, basis: a.method === 'PERCENT' ? ('PER_CUTOFF' as const) : a.basis },
  );
export type AllowanceSetting = z.infer<typeof AllowanceSetting>;

/** Whether an allowance is paid to an employee at this position who worked at these detachments. */
export function allowanceApplies(a: Pick<AllowanceSetting, 'appliesTo' | 'ids'>, employee: { id: number; positionId: number; detachmentIds: readonly number[] }): boolean {
  switch (a.appliesTo) {
    case 'ALL':
      return true;
    case 'POSITIONS':
      return a.ids.includes(employee.positionId);
    case 'DETACHMENTS':
      return employee.detachmentIds.some((id) => a.ids.includes(id));
    case 'EMPLOYEES':
      return a.ids.includes(employee.id);
  }
}

/**
 * A leave code the Timesheet lists under the branches, e.g. "VL" Vacation leave: a day entered
 * in its row files that leave type for the day.
 */
export const LeaveCodeSetting = z.object({
  code: z
    .string()
    .trim()
    .min(1, 'Required')
    .max(10, 'Up to 10 characters')
    .regex(/^[A-Za-z0-9-]+$/, 'Letters, digits and dashes only')
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(1, 'Required').max(60),
  type: LeaveType,
});
export type LeaveCodeSetting = z.infer<typeof LeaveCodeSetting>;

export const DEFAULT_LEAVE_CODES: LeaveCodeSetting[] = [
  { code: 'VL', name: 'Vacation leave', type: 'VACATION' },
  { code: 'SL', name: 'Sick leave', type: 'SICK' },
  { code: 'EL', name: 'Emergency leave', type: 'EMERGENCY' },
  { code: 'SIL', name: 'Service incentive leave', type: 'SERVICE_INCENTIVE' },
  { code: 'ML', name: 'Maternity leave', type: 'MATERNITY' },
  { code: 'PL', name: 'Paternity leave', type: 'PATERNITY' },
  { code: 'SPL', name: 'Solo parent leave', type: 'SOLO_PARENT' },
];

/** The row a leave shows in on the timesheet: its own code, else the first code of its type. */
export function leaveRowCode(leave: { code: string | null; type: LeaveType }, codes: readonly LeaveCodeSetting[]): string {
  if (leave.code && codes.some((c) => c.code === leave.code)) return leave.code;
  return codes.find((c) => c.type === leave.type)?.code ?? leave.code ?? leave.type;
}

export const SettingsInput = z.object({
  company: CompanySettings,
  payroll: PayrollSettings,
  billing: BillingSettings,
  bank: BankSettings.default({ bocCompanyCode: '', bocMotherAccount: '' }),
  /** SSS, PhilHealth and Pag-IBIG: Settings → Deductions. */
  statutory: StatutorySettings.default(STATUTORY_DEFAULTS),
  signatories: z.array(Signatory).max(5),
  /** The shifts the DTR template offers (Day and Night when there are none). */
  shifts: z
    .array(ShiftSetting)
    .max(100, 'Up to 100 shifts')
    .default([])
    .superRefine(uniqueBy((x) => `${x.start}-${x.end}`, 'end'))
    .superRefine((list, ctx) => {
      // Codes are optional, but two shifts can't share one.
      const seen = new Set<string>();
      list.forEach((s, i) => {
        const code = s.code?.toLowerCase();
        if (!code) return;
        if (seen.has(code)) ctx.addIssue({ code: 'custom', path: [i, 'code'], message: 'Already in the list' });
        seen.add(code);
      });
    }),
  loanTypes: z
    .array(LoanTypeSetting)
    .max(50)
    .superRefine(uniqueBy((x) => `${x.agency}|${byName(x)}`, 'name')),
  /** Leave codes the Timesheet lists under the branches. */
  leaveCodes: z
    .array(LeaveCodeSetting)
    .max(30, 'Up to 30 leave codes')
    .default(DEFAULT_LEAVE_CODES)
    .superRefine(uniqueBy((x) => x.code.trim().toUpperCase(), 'code')),
  /** Allowances added to payroll runs computed after saving. */
  allowances: z
    .array(AllowanceSetting)
    .max(30)
    .default([])
    .superRefine(uniqueBy(byName, 'name')),
});
export type SettingsInput = z.input<typeof SettingsInput>;
export type Settings = z.output<typeof SettingsInput>;
