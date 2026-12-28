import type { PayFrequency } from '@payroll/shared';
import { dec } from './money.js';
import type { PagibigRate, PayRule, PhilhealthRate, SssBracket, TaxBracket } from './tables.js';

// Published government rates used to seed the effective-dated tables. After seeding, the
// database is the source of truth: rate changes are new rows, not code changes.

export interface Effective<T> {
  effectiveFrom: string;
  rows: T;
}

/** SSS schedule effective January 2025: 15% (ER 10%, EE 5%), MSC ₱5,000-₱35,000, MPF above ₱20,000. */
export function sss2025(): Effective<SssBracket[]> {
  const rows: SssBracket[] = [];
  for (let i = 0; i <= 60; i++) {
    const msc = 5000 + 500 * i;
    const regular = Math.min(msc, 20000);
    const mpf = Math.max(0, msc - 20000);
    rows.push({
      rangeFrom: dec(i === 0 ? 0 : msc - 250),
      rangeTo: i === 60 ? null : dec(msc).plus('249.99'),
      msc: dec(msc),
      eeRegular: dec(regular).times('0.05'),
      erRegular: dec(regular).times('0.10'),
      ec: dec(msc < 15000 ? 10 : 30),
      eeMpf: dec(mpf).times('0.05'),
      erMpf: dec(mpf).times('0.10'),
    });
  }
  return { effectiveFrom: '2025-01-01', rows };
}

/** PhilHealth premium effective 2024: 5% of basic, shared equally, floor ₱10,000, ceiling ₱100,000. */
export function philhealth2024(): Effective<PhilhealthRate> {
  return {
    effectiveFrom: '2024-01-01',
    rows: { premiumRate: dec('0.05'), eeShare: dec('0.5'), floor: dec(10000), ceiling: dec(100000) },
  };
}

/** Pag-IBIG effective February 2024: 2% EE/ER on up to ₱10,000 (1% EE at ₱1,500 and below). */
export function pagibig2024(): Effective<PagibigRate> {
  return {
    effectiveFrom: '2024-02-01',
    rows: {
      lowThreshold: dec(1500),
      eeRateLow: dec('0.01'),
      eeRateHigh: dec('0.02'),
      erRate: dec('0.02'),
      maxFundSalary: dec(10000),
    },
  };
}

const bracket = (rangeFrom: string, baseTax: string, rate: string): TaxBracket => ({
  rangeFrom: dec(rangeFrom),
  baseTax: dec(baseTax),
  rate: dec(rate),
});

/** BIR withholding tax tables under TRAIN, effective January 2023. */
export function withholding2023(): Effective<Record<PayFrequency, TaxBracket[]>> {
  return {
    effectiveFrom: '2023-01-01',
    rows: {
      WEEKLY: [
        bracket('0', '0', '0'),
        bracket('4808', '0', '0.15'),
        bracket('7692', '432.60', '0.20'),
        bracket('15385', '1971.20', '0.25'),
        bracket('38462', '7740.45', '0.30'),
        bracket('153846', '42355.65', '0.35'),
      ],
      SEMI_MONTHLY: [
        bracket('0', '0', '0'),
        bracket('10417', '0', '0.15'),
        bracket('16667', '937.50', '0.20'),
        bracket('33333', '4270.70', '0.25'),
        bracket('83333', '16770.70', '0.30'),
        bracket('333333', '91770.70', '0.35'),
      ],
      MONTHLY: [
        bracket('0', '0', '0'),
        bracket('20833', '0', '0.15'),
        bracket('33333', '1875.00', '0.20'),
        bracket('66667', '8541.80', '0.25'),
        bracket('166667', '33541.80', '0.30'),
        bracket('666667', '183541.80', '0.35'),
      ],
    },
  };
}

/** DOLE premium pay rules (Labor Code, Handbook on Workers' Statutory Monetary Benefits). */
export function dolePayRules(): Effective<{ rules: PayRule[]; ndRate: string }> {
  const rule = (dayType: PayRule['dayType'], day: string, ot: string): PayRule => ({
    dayType,
    dayMultiplier: dec(day),
    otMultiplier: dec(ot),
  });
  return {
    effectiveFrom: '2020-01-01',
    rows: {
      ndRate: '0.10',
      rules: [
        // A guard's rest day is paid as a regular day, so there are no rest-day rules.
        rule('REGULAR', '1.00', '1.25'),
        rule('SPECIAL_HOLIDAY', '1.30', '1.30'),
        rule('REGULAR_HOLIDAY', '2.00', '1.30'),
      ],
    },
  };
}
