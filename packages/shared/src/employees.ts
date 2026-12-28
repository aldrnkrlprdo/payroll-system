import { z } from 'zod';

export const EmploymentStatus = z.enum([
  'ACTIVE',
  'NEWLY_HIRED',
  'FLOATING',
  'RESHUFFLED',
  'ON_LEAVE',
  'AWOL',
  'RESIGNED',
  'RETIRED',
  'TERMINATED',
]);
export type EmploymentStatus = z.infer<typeof EmploymentStatus>;

export const EMPLOYMENT_STATUS_LABELS: Record<EmploymentStatus, string> = {
  ACTIVE: 'Active',
  NEWLY_HIRED: 'Newly hired',
  FLOATING: 'Floating',
  RESHUFFLED: 'Re-shuffled',
  ON_LEAVE: 'On leave',
  AWOL: 'AWOL',
  RESIGNED: 'Resigned',
  RETIRED: 'Retired',
  TERMINATED: 'Terminated',
};

/** Statuses that are included in payroll runs. */
export const PAYABLE_STATUSES: readonly EmploymentStatus[] = ['ACTIVE', 'NEWLY_HIRED', 'RESHUFFLED', 'ON_LEAVE'];

export const PayFrequency = z.enum(['SEMI_MONTHLY', 'WEEKLY', 'MONTHLY']);
export type PayFrequency = z.infer<typeof PayFrequency>;

export const PAY_FREQUENCY_LABELS: Record<PayFrequency, string> = { SEMI_MONTHLY: 'Semi-monthly', WEEKLY: 'Weekly', MONTHLY: 'Monthly' };

/**
 * Tax status codes as used in the client's masterfile (Z, S, H, M, H1-H5, M1-M6, S1-S5, W).
 * They predate the TRAIN law and no longer change withholding, but are kept on record.
 */
export const TAX_STATUS_CODES = [
  'Z', 'S', 'S1', 'S2', 'S3', 'S4', 'S5',
  'H', 'H1', 'H2', 'H3', 'H4', 'H5',
  'M', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6',
  'W',
] as const;
export const TaxStatus = z.enum(TAX_STATUS_CODES);
export type TaxStatus = z.infer<typeof TaxStatus>;

/** A single parent has no PhilHealth employee share and no withholding tax deducted from their pay. */
export const MaritalStatus = z.enum(['SINGLE', 'MARRIED', 'WIDOWED', 'SEPARATED', 'SINGLE_PARENT']);
export type MaritalStatus = z.infer<typeof MaritalStatus>;
export const MARITAL_STATUS_LABELS: Record<MaritalStatus, string> = {
  SINGLE: 'Single',
  MARRIED: 'Married',
  WIDOWED: 'Widowed',
  SEPARATED: 'Separated',
  SINGLE_PARENT: 'Single parent',
};

/**
 * The government deductions a contractual employee can have taken; none is taken unless ticked on
 * their record. Settings deductions (e.g. the cash bond), loans and their own deductions go as for
 * anyone, by the Allowances tab and Settings.
 */
export const ContractualDeduction = z.enum(['SSS', 'PHILHEALTH', 'PAGIBIG', 'TAX']);
export type ContractualDeduction = z.infer<typeof ContractualDeduction>;
export const CONTRACTUAL_DEDUCTION_LABELS: Record<ContractualDeduction, string> = {
  SSS: 'SSS',
  PHILHEALTH: 'PhilHealth',
  PAGIBIG: 'Pag-IBIG',
  TAX: 'Withholding tax',
};

/**
 * Guards: sick and vacation leave is no work, no pay, and it reduces their SIL. Head office staff:
 * sick and vacation leave is paid from their yearly credits (beyond them it is unpaid), and no SIL.
 */
export const EmployeeGroup = z.enum(['GUARD', 'HEAD_OFFICE']);
export type EmployeeGroup = z.infer<typeof EmployeeGroup>;
export const EMPLOYEE_GROUP_LABELS: Record<EmployeeGroup, string> = { GUARD: 'Guard', HEAD_OFFICE: 'Head office' };

/** The detachment's minimum wage, or a daily rate of the employee's own (above that minimum, or fixed). */
export const RateType = z.enum(['AREA_MINIMUM', 'FIXED_DAILY', 'MONTHLY']);
export type RateType = z.infer<typeof RateType>;

export const RATE_TYPE_LABELS: Record<RateType, string> = {
  AREA_MINIMUM: 'Detachment minimum wage',
  FIXED_DAILY: 'Above minimum / fixed daily rate',
  MONTHLY: 'Monthly salary (÷ days a month)',
};

/** A monthly salary's daily rate: the salary over the days a month in Settings (e.g. 26), to the centavo. */
export const monthlyToDaily = (monthly: number, daysPerMonth: number) => Math.round((monthly / daysPerMonth) * 100) / 100;

/** The government agency a loan is from. Its loan types are listed in Settings. */
export const GovAgency = z.enum(['SSS', 'PAGIBIG']);
export type GovAgency = z.infer<typeof GovAgency>;

export const GOV_AGENCY_LABELS: Record<GovAgency, string> = { SSS: 'SSS', PAGIBIG: 'Pag-IBIG' };

/** A loan's full name, e.g. "SSS Salary loan", for payslips and lists. */
export const loanName = (agency: GovAgency, type: string) => `${GOV_AGENCY_LABELS[agency]} ${type}`;

/**
 * Only Active loans are deducted, in the cut-offs between their From and Until dates. On hold,
 * Paid and Inactive loans are not (Deactivate sets Inactive and records the date as the Until date).
 */
export const LoanStatus = z.enum(['ACTIVE', 'ON_HOLD', 'PAID', 'INACTIVE']);
export type LoanStatus = z.infer<typeof LoanStatus>;

export const LOAN_STATUS_LABELS: Record<LoanStatus, string> = { ACTIVE: 'Active', ON_HOLD: 'On hold', PAID: 'Paid', INACTIVE: 'Inactive' };

/** Statuses whose loans payroll deducts, within their dates. */
export const DEDUCTED_LOAN_STATUSES: readonly LoanStatus[] = ['ACTIVE'];

/**
 * The cut-off each agency's loans are deducted from, by the payroll that pays them out:
 * SSS on the 10th (the 16th-end cut-off), Pag-IBIG on the 25th (the 1st-15th cut-off).
 */
export const AGENCY_DEDUCT_ON: Record<GovAgency, 'FIRST' | 'SECOND'> = { SSS: 'SECOND', PAGIBIG: 'FIRST' };

/** A loan's usual term: 24 months (48 semi-monthly cut-offs), counted from its first deduction. */
export const DEFAULT_LOAN_TERM_MONTHS = 24;

/**
 * The last day of a term that starts on `from` ("YYYY-MM-DD"): the day before the same date
 * `months` later, e.g. 2026-01-01 → 2027-12-31. A day past the month's end is moved back to it.
 */
export function loanUntilDate(from: string, months = DEFAULT_LOAN_TERM_MONTHS): string {
  const [y, m, d] = from.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  const end = new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay)));
  end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
}

/** Which cut-off of the month a deduction is taken from. */
export const CutoffHalf = z.enum(['FIRST', 'SECOND', 'BOTH']);
export type CutoffHalf = z.infer<typeof CutoffHalf>;

/** Money as a decimal string, e.g. "1537.73". Never a float. */
export const MoneyString = z
  .string()
  .trim()
  .regex(/^-?\d{1,10}(\.\d{1,2})?$/, 'Enter an amount with up to 2 decimals');

export const IsoDate = z.iso.date();

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const optionalDate = IsoDate.nullable().optional().or(z.literal('').transform(() => null));

const digitsId = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .transform((v) => v.replace(/[\s-]/g, ''))
    .refine((v) => v === '' || (/^\d+$/.test(v) && v.length >= min && v.length <= max), {
      message: `${label} must be ${min === max ? min : `${min}-${max}`} digits`,
    })
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const leaveCredits = z
  .union([z.literal('').transform(() => null), z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/, 'Enter the days, e.g. 5 or 7.5')])
  .nullable()
  .optional();

/**
 * An employee number in one form for comparing: trimmed, upper case, and without the leading zeros
 * of a number, so "00001", "0001" and "1" are the same employee.
 */
export function normalizeEmployeeNo(no: string | null | undefined): string {
  const v = (no ?? '').trim().toUpperCase();
  return /^\d+$/.test(v) ? String(BigInt(v)) : v.replace(/(^|[^0-9])0+(?=\d)/g, '$1');
}

/**
 * Whether an employee is one of the officers in Settings → Payroll (e.g. the owners, employee no.
 * 1, 2 and 10 in any format): while Active they need no DTR, and payroll pays them fixed days.
 */
export function isOfficer(employee: { employeeNo: string | null; status: string }, officerNos: readonly string[]): boolean {
  if (employee.status !== 'ACTIVE' || !employee.employeeNo) return false;
  const no = normalizeEmployeeNo(employee.employeeNo);
  return officerNos.some((o) => normalizeEmployeeNo(o) === no);
}

/**
 * Whether an employee is not on timekeeping: an Active officer listed in Settings, paid fixed days.
 * They have no DTR Entry, and DTR uploads skip their rows. Head office staff are on timekeeping:
 * paid by their DTR like guards, with leave credits instead of SIL.
 */
export function notOnTimekeeping(employee: { group: string; employeeNo: string | null; status: string }, officerNos: readonly string[]): boolean {
  return isOfficer(employee, officerNos);
}

/** Fields of the employee masterfile form (Personal + Employment information). */
export const EmployeeInput = z.object({
  employeeNo: optionalText(30),
  lastName: z.string().trim().min(1, 'Required').max(80),
  firstName: z.string().trim().min(1, 'Required').max(80),
  middleName: optionalText(80),
  suffix: optionalText(10),
  taxStatus: TaxStatus.nullable().optional(),
  maritalStatus: MaritalStatus.nullable().optional(),
  dateOfBirth: optionalDate,

  bankAccount: optionalText(40),
  tin: digitsId('TIN', 9, 12),
  sssNo: digitsId('SSS number', 10, 10),
  // PINs are 12 digits; the existing masterfile has many 11-digit values where Excel dropped a leading zero.
  philhealthNo: digitsId('PhilHealth number', 11, 12),
  pagibigNo: digitsId('Pag-IBIG number', 12, 12),
  licenseNo: optionalText(40),
  licenseExpiry: optionalDate,

  dateHired: optionalDate,
  positionId: z.number().int().positive(),
  detachmentId: z.number().int().positive().nullable().optional(),
  status: EmploymentStatus,
  statusEffectiveDate: optionalDate,
  payFrequency: PayFrequency,
  /** Left out (e.g. by a bulk upload without the column), it stays as it is; new employees are guards. */
  group: EmployeeGroup.optional(),
  /** Head office staff's own VL and SL credits a year; empty takes the number in Settings. Left out, they stay as they are. */
  vlCredits: leaveCredits,
  slCredits: leaveCredits,
  /** In a contractual position, the deductions taken (the Deductions tab); none else is. Left out (the profile form, a bulk upload), they stay as they are. */
  contractualDeductions: z.array(ContractualDeduction).optional(),
  rateType: RateType,
  // Empty on the detachment minimum wage, where the form has no daily rate to enter.
  dailyRate: MoneyString.nullable().optional().or(z.literal('').transform(() => null)),
  // A monthly salary's amount; empty for the other rate types.
  monthlyRate: MoneyString.nullable().optional().or(z.literal('').transform(() => null)),
});
export type EmployeeInput = z.input<typeof EmployeeInput>;
export type EmployeeData = z.output<typeof EmployeeInput>;

export const LoanInput = z
  .object({
    agency: GovAgency,
    /** One of the agency's loan types in Settings. */
    type: z.string().trim().min(1, 'Select the loan type').max(60),
    status: LoanStatus,
    /** When the agency granted the loan. */
    grantedDate: z.iso.date('Select the granted date'),
    amortization: MoneyString,
    deductOn: CutoffHalf,
    startDate: IsoDate,
    endDate: optionalDate,
    /** The total loan amount granted; the payslip shows what is left of it. */
    principal: MoneyString.refine((v) => Number(v) > 0, 'Enter an amount above 0').nullable().optional(),
    notes: optionalText(200),
  })
  .superRefine((l, ctx) => {
    // Deductions start once the loan is granted.
    if (l.grantedDate && l.grantedDate > l.startDate) ctx.addIssue({ code: 'custom', path: ['grantedDate'], message: 'After the From Date' });
    if (l.endDate && l.endDate < l.startDate) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'Before the From Date' });
  });
export type LoanInput = z.input<typeof LoanInput>;

export const LoanDeactivateInput = z.object({ endDate: IsoDate });
export type LoanDeactivateInput = z.input<typeof LoanDeactivateInput>;

/** How many months before a security license expires that it is flagged. */
export const LICENSE_WARNING_MONTHS = 3;

/**
 * Whether a license has expired, or expires within LICENSE_WARNING_MONTHS of `today`. Dates are ISO;
 * a license is still valid on its expiry date.
 */
export function licenseAlert(expiry: string | null | undefined, today: string): 'EXPIRED' | 'EXPIRING' | null {
  if (!expiry) return null;
  if (expiry < today) return 'EXPIRED';
  const warnFrom = new Date(`${today}T00:00:00Z`);
  warnFrom.setUTCMonth(warnFrom.getUTCMonth() + LICENSE_WARNING_MONTHS);
  return expiry <= warnFrom.toISOString().slice(0, 10) ? 'EXPIRING' : null;
}

export const EmployeeListQuery = z.object({
  search: z.string().trim().max(80).optional(),
  status: EmploymentStatus.optional(),
  detachmentId: z.coerce.number().int().positive().optional(),
  /** Only these employees, as comma-separated IDs, e.g. "12,40". */
  ids: z
    .string()
    .regex(/^\d+(,\d+)*$/)
    .transform((v) => v.split(',').map(Number))
    .optional(),
  sort: z.enum(['name', 'employeeNo', 'position', 'detachment', 'dateHired', 'status']).default('employeeNo'),
  dir: z.enum(['asc', 'desc']).default('asc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(50),
});
export type EmployeeListQuery = z.input<typeof EmployeeListQuery>;
export type EmployeeSort = z.output<typeof EmployeeListQuery>['sort'];
