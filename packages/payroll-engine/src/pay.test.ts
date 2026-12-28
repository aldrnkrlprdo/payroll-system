import { describe, expect, it } from 'vitest';
import { dec } from './money.js';
import { categoryPay, computePayrollLine, daysPayPerCutoff, lessAbsences } from './pay.js';
import { dolePayRules, pagibig2024, philhealth2024, sss2025, withholding2023 } from './rates.js';
import type { RateTables } from './tables.js';

const dole = dolePayRules().rows;
const tables: RateTables = {
  sss: sss2025().rows,
  philhealth: { ...philhealth2024().rows, premiumRate: dec('0.025') },
  pagibig: pagibig2024().rows,
  tax: withholding2023().rows.SEMI_MONTHLY,
  payRules: dole.rules,
  ndRate: dec(dole.ndRate),
};
const NCR = dec('695');
const hourly = NCR.div(8);

describe('premium pay', () => {
  it('pays regular OT at 125% (golden: VALLES 11 days × 4h OT = 4,778.13)', () => {
    expect(categoryPay('RWD_OT', dec(44), hourly, tables.payRules, tables.ndRate).amount.toFixed(2)).toBe('4778.13');
  });

  it('pays a monthly salary exactly when the daily rate is not rounded first', () => {
    // 20,000 a month over 26 days, 13 days (104 hours) in the cut-off: half the salary, not 13 × 769.23 = 9,999.99.
    const monthlyHourly = dec(20000).div(26).div(8);
    expect(categoryPay('RWD', dec(104), monthlyHourly, tables.payRules, tables.ndRate).amount.toFixed(2)).toBe('10000.00');
  });

  it('applies DOLE multipliers', () => {
    const rate = (cat: Parameters<typeof categoryPay>[0]) =>
      categoryPay(cat, dec(8), dec(100), tables.payRules, tables.ndRate);
    expect(rate('RHD').amount.toFixed(2)).toBe('1600.00'); // 200%
    expect(rate('RHD_OT').amount.toFixed(2)).toBe('2080.00'); // 260%
    // A guard's rest day is a regular day: rest-day hours at the work-day rate.
    expect(rate('RDRH_OT').amount.toFixed(2)).toBe('2080.00'); // 260%
    expect(rate('SHRD').amount.toFixed(2)).toBe('1040.00'); // 130%
    expect(rate('RD_OT').amount.toFixed(2)).toBe('1000.00'); // 125%
    const rwnOt = rate('RWN_OT');
    expect(rwnOt.amount.plus(rwnOt.nightDiff).toFixed(2)).toBe('1100.00'); // 137.5%
  });

  it('converts 5 days SIL to a per-cut-off incentive (golden: 144.79)', () => {
    expect(daysPayPerCutoff(NCR, dec(5), 24).toFixed(2)).toBe('144.79');
  });

  it('takes a fifth of SIL off per day absent, down to nothing from 5 days', () => {
    const sil = (absent: string) => lessAbsences(dec(250), dec(absent)).toFixed(2);
    expect(sil('0')).toBe('250.00'); // complete attendance
    expect(sil('1')).toBe('200.00');
    expect(sil('2')).toBe('150.00');
    expect(sil('0.5')).toBe('225.00'); // half a day of leave
    expect(sil('4')).toBe('50.00');
    expect(sil('5')).toBe('0.00');
    expect(sil('7')).toBe('0.00');
  });
});

describe('computePayrollLine', () => {
  it('reproduces VALLES, AUG 16-31 2026 (11 × 12h day shifts)', () => {
    const r = computePayrollLine({
      half: 'SECOND',
      dailyRate: NCR,
      hours: { RWD: dec(88), RWD_OT: dec(44) },
      allowance: daysPayPerCutoff(NCR, dec(5), 24),
      otherDeductions: dec(50),
      loans: [],
      minimumWageEarner: true,
      firstHalf: { basicPay: dec('9023.71'), sss: dec(450), philhealth: dec('112.80'), pagibig: dec(100) },
      tables,
    });
    expect(r.basicPay.toFixed(2)).toBe('7645.00');
    expect(r.allowance.toFixed(2)).toBe('144.79'); // SIL, an allowance in Settings
    expect(r.basicPay.plus(r.allowance).toFixed(2)).toBe('7789.79'); // the template's GROSS PAY
    expect(r.overtimePay.toFixed(2)).toBe('4778.13');
    expect(r.contributions.sss.ee.toFixed(2)).toBe('375.00');
    expect(r.contributions.philhealth.ee.toFixed(2)).toBe('95.56');
    expect(r.contributions.pagibig.ee.toFixed(2)).toBe('100.00');
    expect(r.totalDeductions.toFixed(2)).toBe('620.56');
    expect(r.withholdingTax.toFixed(2)).toBe('0.00');
    // Template net also includes holiday pay of 3,784.28 encoded separately. The parts sum to
    // exactly 15,731.635; Excel shows 15,731.63 only because of binary float error.
    expect(r.netPay.plus('3784.28').toFixed(2)).toBe('15731.64');
  });

  it('deducts loans and adds reimbursements outside gross', () => {
    const r = computePayrollLine({
      half: 'FIRST',
      dailyRate: NCR,
      hours: { RWD: dec(96) },
      otherDeductions: dec(50),
      loans: [{ agency: 'SSS', type: 'Salary loan', amount: dec('1537.73') }],
      reimbursements: dec(500),
      minimumWageEarner: true,
      tables,
    });
    expect(r.grossPay.toFixed(2)).toBe('8340.00');
    expect(r.loanTotal.toFixed(2)).toBe('1537.73');
    expect(r.netPay.toFixed(2)).toBe(
      r.grossPay.minus(r.totalDeductions).plus(500).toFixed(2),
    );
  });

  it('withholds tax for non-minimum-wage earners', () => {
    const r = computePayrollLine({
      half: 'FIRST',
      dailyRate: dec(2000),
      hours: { RWD: dec(96) },
      loans: [],
      minimumWageEarner: false,
      tables,
    });
    // gross 24,000 − SSS 1,000 (MSC 24,000 capped regular 20,000 + MPF 4,000 → 1,200) etc.
    expect(r.grossPay.toFixed(2)).toBe('24000.00');
    expect(r.withholdingTax.gt(0)).toBe(true);
  });

  it('pays approved leave at the daily rate and counts it in the contribution base', () => {
    const base = {
      half: 'FIRST' as const,
      dailyRate: NCR,
      loans: [],
      minimumWageEarner: true,
      tables,
    };
    const worked = computePayrollLine({ ...base, hours: { RWD: dec(80) } });
    const withLeave = computePayrollLine({ ...base, hours: { RWD: dec(64) }, paidLeaveDays: dec(2) });
    expect(withLeave.leavePay.toFixed(2)).toBe('1390.00');
    expect(withLeave.contributionBase.toFixed(2)).toBe(worked.basicPay.toFixed(2));
    expect(withLeave.grossPay.toFixed(2)).toBe(worked.grossPay.toFixed(2));
    expect(withLeave.contributions.sss.ee.toFixed(2)).toBe(worked.contributions.sss.ee.toFixed(2));
  });

  it('books employer shares without deducting employee shares when nothing is paid', () => {
    const r = computePayrollLine({
      half: 'SECOND',
      dailyRate: NCR,
      hours: {},
      loans: [],
      minimumWageEarner: true,
      deductEmployeeShares: false,
      firstHalf: { basicPay: dec('9023.71'), sss: dec(450), philhealth: dec('112.80'), pagibig: dec(100) },
      tables,
    });
    expect(r.contributions.sss.er.toFixed(2)).toBe('900.00');
    expect(r.contributions.pagibig.er.toFixed(2)).toBe('180.47'); // 2% of 9,023.71, under the 10,000 cap
    expect(r.contributions.pagibig.ee.toFixed(2)).toBe('0.00');
    expect(r.netPay.toFixed(2)).toBe('0.00');
  });

  it('adds allowances to gross pay, taxing only the taxable ones', () => {
    const base = {
      half: 'FIRST' as const,
      dailyRate: dec(2000),
      hours: { RWD: dec(80) },
      loans: [],
      minimumWageEarner: false,
      tables,
    };
    const none = computePayrollLine(base);
    const taxable = computePayrollLine({ ...base, allowance: dec(1000) });
    const nonTaxable = computePayrollLine({ ...base, nonTaxableAllowance: dec(1000) });
    expect(taxable.grossPay.minus(none.grossPay).toFixed(2)).toBe('1000.00');
    expect(nonTaxable.grossPay.minus(none.grossPay).toFixed(2)).toBe('1000.00');
    expect(taxable.taxableIncome.minus(none.taxableIncome).toFixed(2)).toBe('1000.00');
    expect(nonTaxable.taxableIncome.toFixed(2)).toBe(none.taxableIncome.toFixed(2));
    expect(nonTaxable.withholdingTax.toFixed(2)).toBe(none.withholdingTax.toFixed(2));
    expect(taxable.withholdingTax.gt(none.withholdingTax)).toBe(true);
    expect(nonTaxable.netPay.minus(none.netPay).toFixed(2)).toBe('1000.00');
    expect(taxable.contributions.sss.ee.toFixed(2)).toBe(none.contributions.sss.ee.toFixed(2));
  });
});

describe('exemptions', () => {
  it("leaves out a single parent's PhilHealth share and withholding tax, keeping the employer's share", () => {
    const base = { half: 'FIRST' as const, dailyRate: dec(2000), hours: { RWD: dec(88) }, loans: [], minimumWageEarner: false, tables };
    const normal = computePayrollLine(base);
    const exempt = computePayrollLine({ ...base, exempt: { philhealth: true, withholdingTax: true } });
    expect(normal.contributions.philhealth.ee.gt(0)).toBe(true);
    expect(normal.withholdingTax.gt(0)).toBe(true);
    expect(exempt.contributions.philhealth.ee.toFixed(2)).toBe('0.00');
    expect(exempt.withholdingTax.toFixed(2)).toBe('0.00');
    expect(exempt.contributions.philhealth.er.toFixed(2)).toBe(normal.contributions.philhealth.er.toFixed(2));
    expect(exempt.contributions.sss.ee.toFixed(2)).toBe(normal.contributions.sss.ee.toFixed(2));
  });

  it("takes an employee's own SSS, PhilHealth and Pag-IBIG shares in place of the computed ones, keeping the employer's shares", () => {
    const base = { half: 'FIRST' as const, dailyRate: dec(2000), hours: { RWD: dec(88) }, loans: [], minimumWageEarner: false, tables };
    const normal = computePayrollLine(base);
    const own = computePayrollLine({ ...base, override: { sss: dec(300), pagibig: null } });
    expect(own.contributions.sss.ee.toFixed(2)).toBe('300.00');
    expect(own.contributions.pagibig.ee.toFixed(2)).toBe('0.00');
    expect(own.contributions.philhealth.ee.toFixed(2)).toBe(normal.contributions.philhealth.ee.toFixed(2));
    expect(own.contributions.sss.er.toFixed(2)).toBe(normal.contributions.sss.er.toFixed(2));
    // No pay, nothing to deduct the share from.
    expect(computePayrollLine({ ...base, override: { sss: dec(300) }, deductEmployeeShares: false }).contributions.sss.ee.toFixed(2)).toBe('0.00');
  });
});

describe('deductions from Settings', () => {
  const rule = (method: 'FIXED' | 'PERCENT', employee: string, employer: string, beforeTax = true, percentOf: 'BASIC' | 'GROSS' = 'BASIC') => ({
    method,
    percentOf,
    employee: dec(employee),
    employer: dec(employer),
    beforeTax,
  });
  // 10 days × 8h at 1,000 a day = 10,000 basic, plus 2h regular OT = 312.50.
  const base = {
    half: 'FIRST' as const,
    dailyRate: dec(1000),
    hours: { RWD: dec(80), RWD_OT: dec(2) },
    loans: [],
    minimumWageEarner: false,
    tables,
  };

  it('takes statutory shares as a percentage of basic or gross pay, or a fixed amount', () => {
    const r = computePayrollLine({
      ...base,
      statutory: {
        sss: { ...rule('PERCENT', '5', '10'), ec: dec(5) },
        philhealth: rule('PERCENT', '2.5', '2.5', true, 'GROSS'),
        pagibig: rule('FIXED', '100', '100'),
      },
    });
    expect(r.grossPay.toFixed(2)).toBe('10312.50');
    expect(r.contributions.sss.ee.toFixed(2)).toBe('500.00');
    expect(r.contributions.sss.er.toFixed(2)).toBe('1000.00');
    expect(r.contributions.sss.ec.toFixed(2)).toBe('5.00');
    expect(r.contributions.philhealth.ee.toFixed(2)).toBe('257.81'); // 2.5% of gross
    expect(r.contributions.pagibig.ee.toFixed(2)).toBe('100.00');
    // All before tax: 10,312.50 − 857.81.
    expect(r.taxableIncome.toFixed(2)).toBe('9454.69');
  });

  it('leaves a turned-off contribution out, and an after-tax one in taxable income', () => {
    const r = computePayrollLine({
      ...base,
      statutory: { sss: null, philhealth: rule('PERCENT', '2.5', '2.5', false), pagibig: rule('FIXED', '100', '100') },
    });
    expect(r.contributions.sss.ee.toFixed(2)).toBe('0.00');
    expect(r.contributions.sss.er.toFixed(2)).toBe('0.00');
    expect(r.contributions.philhealth.ee.toFixed(2)).toBe('250.00');
    expect(r.taxableIncome.toFixed(2)).toBe('10212.50'); // only Pag-IBIG is before tax
    expect(r.totalDeductions.toFixed(2)).toBe(r.contributions.philhealth.ee.plus(100).plus(r.withholdingTax).toFixed(2));
  });

  it('takes other deductions as fixed amounts or percentages, before or after tax', () => {
    const none = { sss: null, philhealth: null, pagibig: null };
    const r = computePayrollLine({
      ...base,
      statutory: none,
      deductions: [
        { method: 'FIXED', percentOf: 'GROSS', value: dec(50), beforeTax: false },
        { method: 'PERCENT', percentOf: 'GROSS', value: dec(2), beforeTax: true },
      ],
    });
    expect(r.deductions.map((x) => x.toFixed(2))).toEqual(['50.00', '206.25']);
    expect(r.otherDeductions.toFixed(2)).toBe('256.25');
    expect(r.taxableIncome.toFixed(2)).toBe('10106.25'); // less the 2% only
    expect(r.netPay.toFixed(2)).toBe(r.grossPay.minus(256.25).minus(r.withholdingTax).toFixed(2));
  });
});
