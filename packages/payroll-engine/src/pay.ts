import { HOUR_CATEGORY_INFO, withoutRestDays, workDayCategory, type DayType, type GovAgency, type HourCategory } from '@payroll/shared';
import { D, dec, roundMoney, sumMoney, type Dec } from './money.js';
import { semiMonthlyContributions, type ContributionResult, type FirstHalfBooked } from './contributions.js';
import { withholdingTax } from './tax.js';
import type { PayRule, RateTables, SssBracket, TaxBracket } from './tables.js';

export interface CategoryPay {
  hours: Dec;
  /** Pay at the day-type rate (incl. OT premium), before night differential. */
  amount: Dec;
  /** Night differential on top of `amount`. */
  nightDiff: Dec;
}

export function hourlyRate(dailyRate: Dec, hoursPerDay = 8): Dec {
  return dailyRate.div(hoursPerDay);
}

function ruleFor(rules: readonly PayRule[], dayType: DayType): PayRule {
  const rule = rules.find((r) => r.dayType === dayType);
  if (!rule) throw new Error(`No pay rule for ${dayType}`);
  return rule;
}

/** Pay for the hours of one category, a rest-day one at its work-day rate. Each amount is rounded to centavos. */
export function categoryPay(category: HourCategory, hours: Dec, hourly: Dec, rules: readonly PayRule[], ndRate: Dec): CategoryPay {
  const info = HOUR_CATEGORY_INFO[workDayCategory(category)];
  const rule = ruleFor(rules, info.dayType);
  const multiplier = info.overtime ? rule.dayMultiplier.times(rule.otMultiplier) : rule.dayMultiplier;
  const raw = hours.times(hourly).times(multiplier);
  return {
    hours,
    amount: roundMoney(raw),
    nightDiff: info.night ? roundMoney(raw.times(ndRate)) : dec(0),
  };
}

/** Days absent that take a per-cut-off-less-absences allowance to nothing; each takes off 1/5 of it. */
export const ABSENCE_DAYS_TO_ZERO = 5;

/** A per-cut-off amount less a fifth of it for each day absent, never below zero: 250 with 2 days absent → 150. */
export function lessAbsences(amount: Dec, absentDays: Dec): Dec {
  const less = amount.div(ABSENCE_DAYS_TO_ZERO).times(absentDays);
  return less.gte(amount) ? dec(0) : roundMoney(amount.minus(less));
}

/** Days' pay a year paid out per cut-off, e.g. 5 days SIL × daily rate ÷ 24 cut-offs. */
export function daysPayPerCutoff(dailyRate: Dec, daysPerYear: Dec, cutoffsPerYear: number): Dec {
  return roundMoney(dailyRate.times(daysPerYear).div(cutoffsPerYear));
}

export interface LoanDeduction {
  loanId?: number;
  agency: GovAgency;
  /** The loan type name, e.g. "Salary loan". */
  type: string;
  amount: Dec;
}

/**
 * A government contribution as Settings → Deductions sets it: each share a percent of basic or gross
 * pay (e.g. 5 = 5%) or a fixed amount per cut-off. `ec` is SSS's employer EC, an amount.
 */
export interface StatutoryRule {
  method: 'FIXED' | 'PERCENT';
  percentOf: 'BASIC' | 'GROSS';
  employee: Dec;
  employer: Dec;
  ec?: Dec;
  /** The employee's share lowers taxable income. */
  beforeTax: boolean;
}

/** A deduction from Settings: a fixed amount, or a percent of basic or gross pay; before or after tax. */
export interface OtherDeduction {
  method: 'FIXED' | 'PERCENT';
  percentOf: 'BASIC' | 'GROSS';
  /** The amount, or the percent. */
  value: Dec;
  beforeTax: boolean;
}

export interface PayrollLineInput {
  half: 'FIRST' | 'SECOND';
  dailyRate: Dec;
  hoursPerDay?: number;
  hours: Partial<Record<HourCategory, Dec>>;
  /** Approved paid leave in this cut-off, paid at the daily rate. */
  paidLeaveDays?: Dec;
  /** Taxable allowances, part of gross pay and taxable income. */
  allowance?: Dec;
  /** Non-taxable allowances (de minimis), part of gross pay but not of taxable income. */
  nonTaxableAllowance?: Dec;
  /** Approved expense reimbursements (not taxable, not part of gross). */
  reimbursements?: Dec;
  /** Corrections carried from finalized periods; positive adds to net pay. */
  adjustments?: Dec;
  /** Deductions from Settings, e.g. a cash bond, after tax. */
  otherDeductions?: Dec;
  /** Deductions from Settings as fixed amounts or percentages, before or after tax (added to `otherDeductions`). */
  deductions?: readonly OtherDeduction[];
  /**
   * SSS, PhilHealth and Pag-IBIG from Settings (null: turned off), in place of the government
   * tables. Without it they are computed from `tables`, before tax.
   */
  statutory?: { sss: StatutoryRule | null; philhealth: StatutoryRule | null; pagibig: StatutoryRule | null };
  loans: readonly LoanDeduction[];
  minimumWageEarner: boolean;
  /**
   * Deduct the employee's contribution shares (default true). False when nothing is paid in the
   * cut-off: employer shares are still computed, but there is no pay to deduct the employee's from.
   */
  deductEmployeeShares?: boolean;
  /** Deductions the employee is exempt from, e.g. a single parent's PhilHealth share and withholding tax. */
  exempt?: { philhealth?: boolean; withholdingTax?: boolean };
  /**
   * The employee's own SSS, PhilHealth and Pag-IBIG, set on their record: a fixed employee share
   * per cut-off, or null for none deducted. The employer's shares stay as computed.
   */
  override?: Partial<Record<'sss' | 'philhealth' | 'pagibig', Dec | null>>;
  /** For the 2nd cut-off: the 1st cut-off's contribution base (basic + leave pay) and the contributions it booked. */
  firstHalf?: FirstHalfBooked & { basicPay: Dec };
  tables: RateTables;
}

export interface PayrollLineResult {
  hourlyRate: Dec;
  categories: Partial<Record<HourCategory, CategoryPay>>;
  /** Pay for regular hours worked on regular days. */
  basicPay: Dec;
  /** Paid leave days × daily rate. */
  leavePay: Dec;
  /** Basic + leave pay: the base for contributions (and the 2nd cut-off's `firstHalf.basicPay`). */
  contributionBase: Dec;
  nightDiffPay: Dec;
  overtimePay: Dec;
  holidayPay: Dec;
  allowance: Dec;
  nonTaxableAllowance: Dec;
  /** All earnings: basic, leave pay, night differential, overtime, holiday and allowances. */
  grossPay: Dec;
  contributions: ContributionResult;
  taxableIncome: Dec;
  withholdingTax: Dec;
  taxBracket: TaxBracket | null;
  sssBracket: SssBracket | null;
  otherDeductions: Dec;
  /** Each of `input.deductions`, in pesos, in order. */
  deductions: Dec[];
  /** Employee contributions and deductions taken before tax. */
  beforeTaxDeductions: Dec;
  loans: readonly LoanDeduction[];
  loanTotal: Dec;
  totalDeductions: Dec;
  reimbursements: Dec;
  adjustments: Dec;
  netPay: Dec;
}

const HOLIDAY_DAY_TYPES: ReadonlySet<DayType> = new Set(['REGULAR_HOLIDAY', 'SPECIAL_HOLIDAY']);

/** Computes one employee's payroll line for one semi-monthly cut-off. */
export function computePayrollLine(input: PayrollLineInput): PayrollLineResult {
  const { tables } = input;
  const hourly = hourlyRate(input.dailyRate, input.hoursPerDay);
  const zero = dec(0);

  const categories: Partial<Record<HourCategory, CategoryPay>> = {};
  let basicPay = zero;
  let overtimePay = zero;
  let holidayPay = zero;
  let nightDiffPay = zero;

  // A guard's rest day is paid as a regular day: rest-day hours are paid at the work-day rate.
  for (const [cat, hours] of Object.entries(withoutRestDays(input.hours)) as Array<[HourCategory, Dec]>) {
    if (!hours || hours.lte(0)) continue;
    const pay = categoryPay(cat, hours, hourly, tables.payRules, tables.ndRate);
    categories[cat] = pay;
    nightDiffPay = nightDiffPay.plus(pay.nightDiff);
    const info = HOUR_CATEGORY_INFO[cat];
    if (HOLIDAY_DAY_TYPES.has(info.dayType)) holidayPay = holidayPay.plus(pay.amount);
    else if (info.overtime) overtimePay = overtimePay.plus(pay.amount);
    else basicPay = basicPay.plus(pay.amount);
  }

  const allowance = roundMoney(input.allowance ?? zero);
  const nonTaxableAllowance = roundMoney(input.nonTaxableAllowance ?? zero);
  const leavePay = roundMoney(input.dailyRate.times(input.paidLeaveDays ?? zero));
  const contributionBase = basicPay.plus(leavePay);
  const grossPay = contributionBase.plus(nightDiffPay).plus(overtimePay).plus(holidayPay).plus(allowance).plus(nonTaxableAllowance);

  // A share or deduction for the cut-off: a percent of basic or gross pay, or the amount itself.
  const pesos = (method: 'FIXED' | 'PERCENT', percentOf: 'BASIC' | 'GROSS', value: Dec) =>
    method === 'PERCENT' ? roundMoney(D.max(0, percentOf === 'GROSS' ? grossPay : contributionBase).times(value).div(100)) : roundMoney(value);
  const byRule = (rule: StatutoryRule | null) => ({
    ee: rule ? pesos(rule.method, rule.percentOf, rule.employee) : zero,
    er: rule ? pesos(rule.method, rule.percentOf, rule.employer) : zero,
  });
  const st = input.statutory;
  const computed: ContributionResult = st
    ? { sss: { ...byRule(st.sss), ec: st.sss ? roundMoney(st.sss.ec ?? zero) : zero, bracket: null }, philhealth: byRule(st.philhealth), pagibig: byRule(st.pagibig) }
    : semiMonthlyContributions(
        input.half === 'FIRST'
          ? { half: 'FIRST', firstHalfBasic: contributionBase, secondHalfBasic: zero }
          : {
              half: 'SECOND',
              firstHalfBasic: input.firstHalf?.basicPay ?? zero,
              secondHalfBasic: contributionBase,
              firstHalfDeducted: input.firstHalf,
            },
        tables,
      );
  const shares: ContributionResult =
    input.deductEmployeeShares === false
      ? {
          sss: { ...computed.sss, ee: zero },
          philhealth: { ...computed.philhealth, ee: zero },
          pagibig: { ...computed.pagibig, ee: zero },
        }
      : computed;
  // An exempt employee's PhilHealth share isn't deducted; the employer's share stays.
  const exempted: ContributionResult = input.exempt?.philhealth ? { ...shares, philhealth: { ...shares.philhealth, ee: zero } } : shares;
  // The employee's own share set on their record, when there is pay to deduct it from.
  const ov = input.override ?? {};
  const own = <T extends { ee: Dec }>(key: 'sss' | 'philhealth' | 'pagibig', c: T): T => {
    const v = ov[key];
    return v === undefined || input.deductEmployeeShares === false ? c : { ...c, ee: v ? roundMoney(v) : zero };
  };
  const contributions: ContributionResult = {
    sss: own('sss', exempted.sss),
    philhealth: own('philhealth', exempted.philhealth),
    pagibig: own('pagibig', exempted.pagibig),
  };

  const eeContributions = sumMoney([contributions.sss.ee, contributions.philhealth.ee, contributions.pagibig.ee]);
  // Without Settings rules, contributions are all before tax.
  const preTax = (rule: StatutoryRule | null) => !st || (rule?.beforeTax ?? false);
  const others = (input.deductions ?? []).map((x) => ({ amount: pesos(x.method, x.percentOf, x.value), beforeTax: x.beforeTax }));
  const deductions = others.map((x) => x.amount);
  const beforeTaxDeductions = sumMoney([
    ...(preTax(st?.sss ?? null) ? [contributions.sss.ee] : []),
    ...(preTax(st?.philhealth ?? null) ? [contributions.philhealth.ee] : []),
    ...(preTax(st?.pagibig ?? null) ? [contributions.pagibig.ee] : []),
    ...others.filter((x) => x.beforeTax).map((x) => x.amount),
  ]);
  const taxableIncome = D.max(0, roundMoney(grossPay.minus(nonTaxableAllowance).minus(beforeTaxDeductions)));
  const tax = input.exempt?.withholdingTax ? { tax: zero, bracket: null } : withholdingTax(tables.tax, taxableIncome, input.minimumWageEarner);

  const loans = input.loans.map((l) => ({ ...l, amount: roundMoney(l.amount) }));
  const loanTotal = sumMoney(loans.map((l) => l.amount));
  const otherDeductions = roundMoney(input.otherDeductions ?? zero).plus(sumMoney(deductions));
  const totalDeductions = eeContributions.plus(tax.tax).plus(otherDeductions).plus(loanTotal);
  const reimbursements = roundMoney(input.reimbursements ?? zero);
  const adjustments = roundMoney(input.adjustments ?? zero);

  return {
    hourlyRate: hourly,
    categories,
    basicPay,
    leavePay,
    contributionBase,
    nightDiffPay,
    overtimePay,
    holidayPay,
    allowance,
    nonTaxableAllowance,
    grossPay,
    contributions,
    taxableIncome,
    withholdingTax: tax.tax,
    taxBracket: tax.bracket,
    sssBracket: contributions.sss.bracket,
    otherDeductions,
    deductions,
    beforeTaxDeductions,
    loans,
    loanTotal,
    totalDeductions,
    reimbursements,
    adjustments,
    netPay: grossPay.minus(totalDeductions).plus(reimbursements).plus(adjustments),
  };
}
