import type { AllowanceLine, GovAgency, HourCategory, PayrollRunStatus, PeriodStatus } from '@payroll/shared';

export const AMOUNT_KEYS = [
  'basicPay',
  'leavePay',
  'silIncentive',
  'nightDiffPay',
  'overtimePay',
  'restDayPay',
  'holidayPay',
  'allowance',
  'grossPay',
  'sssEe',
  'sssEr',
  'sssEc',
  'philhealthEe',
  'philhealthEr',
  'pagibigEe',
  'pagibigEr',
  'withholdingTax',
  'otherDeductions',
  'loanTotal',
  'totalDeductions',
  'reimbursements',
  'adjustments',
  'netPay',
] as const;
export type AmountKey = (typeof AMOUNT_KEYS)[number];

export type PayrollLineRow = {
  /** Paid on days a month (e.g. 26) as head office staff, not DTR; null otherwise. */
  daysPerMonth: number | null;
  /** One of the officers in Settings → Payroll: no DTR, fixed days. */
  officer: boolean;
  /** Days paid this cut-off without DTR (fixed days or days a month); null when paid by DTR. */
  fixedPayDays: string | null;
  id: number;
  employeeId: number;
  employeeNo: string | null;
  employeeName: string;
  position: string;
  detachment: string | null;
  client: string | null;
  dailyRate: string;
  minimumWageEarner: boolean;
} & Record<AmountKey, string>;

export interface PayrollRun {
  id: number;
  status: PayrollRunStatus;
  computedAt: string;
  computedBy: string | null;
  warnings: string[];
  period: { id: number; code: string; status: PeriodStatus; payDate: string };
  lineCount: number;
  payslipsGenerated: number;
  totals: Record<AmountKey, string>;
  lines: PayrollLineRow[];
}

export interface PayrollLineDetail extends PayrollLineRow {
  runId: number;
  runStatus: PayrollRunStatus;
  period: { id: number; code: string; startDate: string; endDate: string; payDate: string };
  hourlyRate: string;
  taxStatus: string | null;
  sssMsc: string | null;
  details: {
    rateType: string;
    /** The detachment whose minimum wage was paid. Payrolls computed before wages moved to detachments have `area` instead. */
    wageDetachment?: string | null;
    area?: string | null;
    categories: Partial<Record<HourCategory, { hours: string; amount: string; nightDiff: string }>>;
    leaveDays: string;
    leavePay: string;
    contributionBase: string;
    taxableIncome: string;
    firstHalf: { basicPay: string; sss: string; philhealth: string; pagibig: string; source: string } | null;
    detachments: Array<{ id: number; name: string; hours: string }>;
    /** Each allowance paid and deduction taken from Settings. Missing on payrolls computed before allowances moved to Settings. */
    allowances?: AllowanceLine[];
    /** Why some deductions were not taken, e.g. a single parent's PhilHealth share and withholding tax. */
    exempt?: string;
    contractual?: string;
    overrides?: string;
  };
  /** Loans deducted this cut-off, with the balance left after it when the total loan amount is on record. */
  loans: Array<{ agency: GovAgency; type: string; amount: string; balance: string | null }>;
  /** SSS by part: the regular contribution, the MPF (WISP) savings, and the employer's EC. The employee's parts are null when they could not be split. */
  sss: { eeRegular: string | null; eeMpf: string | null; erRegular: string; erMpf: string; ec: string } | null;
  expenses: Array<{ id: number; category: string; description: string; amount: string }>;
  /** What the client was billed per hour of each category (wages + agency fee), over the period's statements. */
  billingRates: Partial<Record<HourCategory, string>>;
  adjustmentItems: Array<{ id: number; description: string; amount: string }>;
  /** Year to date, this line included: the finalized payrolls of earlier cut-offs paid in the same year, by pay date. */
  ytd: {
    year: string;
    employee: { grossPay: string; sss: string; philhealth: string; pagibig: string; withholdingTax: string };
    employer: { sss: string; philhealth: string; pagibig: string };
  };
}

export interface Adjustment {
  id: number;
  employeeId: number;
  employeeNo: string | null;
  employeeName: string;
  description: string;
  amount: string;
  sourcePeriodId: number | null;
  sourcePeriod: string | null;
  createdAt: string;
}
