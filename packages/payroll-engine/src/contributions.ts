import { D, dec, roundMoney, type Dec } from './money.js';
import type { PagibigRate, PhilhealthRate, RateTables, SssBracket } from './tables.js';

export interface Shares {
  ee: Dec;
  er: Dec;
}

export interface SssShares extends Shares {
  ec: Dec;
  bracket: SssBracket;
}

export function findSssBracket(brackets: readonly SssBracket[], compensation: Dec): SssBracket {
  const comp = roundMoney(compensation);
  const bracket = brackets.find((b) => comp.gte(b.rangeFrom) && (b.rangeTo === null || comp.lte(b.rangeTo)));
  if (!bracket) throw new Error(`No SSS bracket for compensation ${comp.toFixed(2)}`);
  return bracket;
}

/** Monthly SSS contribution for a monthly compensation. */
export function sssMonthly(brackets: readonly SssBracket[], compensation: Dec): SssShares {
  const bracket = findSssBracket(brackets, compensation);
  return {
    ee: bracket.eeRegular.plus(bracket.eeMpf),
    er: bracket.erRegular.plus(bracket.erMpf),
    ec: bracket.ec,
    bracket,
  };
}

function philhealthUnrounded(rate: PhilhealthRate, monthlyBasic: Dec) {
  const base = D.min(D.max(monthlyBasic, rate.floor), rate.ceiling);
  const premium = base.times(rate.premiumRate);
  return { ee: premium.times(rate.eeShare), er: premium.times(dec(1).minus(rate.eeShare)) };
}

/** Monthly PhilHealth premium shares for a monthly basic salary. */
export function philhealthMonthly(rate: PhilhealthRate, monthlyBasic: Dec): Shares {
  const s = philhealthUnrounded(rate, monthlyBasic);
  return { ee: roundMoney(s.ee), er: roundMoney(s.er) };
}

function pagibigUnrounded(rate: PagibigRate, monthly: Dec) {
  const base = D.min(monthly, rate.maxFundSalary);
  const eeRate = monthly.lte(rate.lowThreshold) ? rate.eeRateLow : rate.eeRateHigh;
  return { ee: base.times(eeRate), er: base.times(rate.erRate) };
}

/** Monthly Pag-IBIG contribution shares for a monthly compensation. */
export function pagibigMonthly(rate: PagibigRate, monthly: Dec): Shares {
  const s = pagibigUnrounded(rate, monthly);
  return { ee: roundMoney(s.ee), er: roundMoney(s.er) };
}

/** What the month's 1st cut-off booked; employer shares are zero on payrolls computed before they were split. */
export interface FirstHalfBooked {
  sss: Dec;
  philhealth: Dec;
  pagibig: Dec;
  sssEr?: Dec;
  sssEc?: Dec;
  philhealthEr?: Dec;
  pagibigEr?: Dec;
}

export interface SemiMonthlyInput {
  half: 'FIRST' | 'SECOND';
  /** Basic pay of the 1st-15th cut-off. */
  firstHalfBasic: Dec;
  /** Basic pay of the 16th-end cut-off (zero when computing the first half). */
  secondHalfBasic: Dec;
  /** What the 1st cut-off booked (used for the second half). */
  firstHalfDeducted?: FirstHalfBooked;
}

export interface ContributionResult {
  sss: { ee: Dec; er: Dec; ec: Dec; bracket: SssBracket | null };
  philhealth: Shares;
  pagibig: Shares;
}

const ZERO = dec(0);
const NONE: ContributionResult = { sss: { ee: ZERO, er: ZERO, ec: ZERO, bracket: null }, philhealth: { ee: ZERO, er: ZERO }, pagibig: { ee: ZERO, er: ZERO } };

/** Half of a monthly amount, to the centavo. */
export const halfOf = (monthly: Dec) => roundMoney(monthly.div(2));

/**
 * Employee and employer contributions for one semi-monthly cut-off: each cut-off books 50% of the
 * month's SSS (with EC), PhilHealth and Pag-IBIG.
 *  - 1st cut-off: half the monthly amounts on the month projected from its basic (twice the 1st-half basic).
 *  - 2nd cut-off: the monthly amounts on the month's actual basic, less what the 1st cut-off booked,
 *    so the month adds up even when the two halves differ.
 */
export function semiMonthlyContributions(input: SemiMonthlyInput, tables: Pick<RateTables, 'sss' | 'philhealth' | 'pagibig'>): ContributionResult {
  if (input.half === 'FIRST') {
    const basic = input.firstHalfBasic;
    if (basic.lte(0)) return NONE;
    const projected = basic.times(2);
    const sss = sssMonthly(tables.sss, projected);
    const ph = philhealthUnrounded(tables.philhealth, projected);
    const pi = pagibigUnrounded(tables.pagibig, projected);
    return {
      sss: { ee: halfOf(sss.ee), er: halfOf(sss.er), ec: halfOf(sss.ec), bracket: sss.bracket },
      philhealth: { ee: halfOf(ph.ee), er: halfOf(ph.er) },
      pagibig: { ee: halfOf(pi.ee), er: halfOf(pi.er) },
    };
  }

  const month = input.firstHalfBasic.plus(input.secondHalfBasic);
  if (month.lte(0)) return NONE;
  const prior = input.firstHalfDeducted ?? { sss: ZERO, philhealth: ZERO, pagibig: ZERO };
  const sss = sssMonthly(tables.sss, month);
  const ph = philhealthMonthly(tables.philhealth, month);
  const pi = pagibigMonthly(tables.pagibig, month);
  return {
    sss: { ee: sss.ee.minus(prior.sss), er: sss.er.minus(prior.sssEr ?? ZERO), ec: sss.ec.minus(prior.sssEc ?? ZERO), bracket: sss.bracket },
    philhealth: { ee: ph.ee.minus(prior.philhealth), er: ph.er.minus(prior.philhealthEr ?? ZERO) },
    pagibig: { ee: pi.ee.minus(prior.pagibig), er: pi.er.minus(prior.pagibigEr ?? ZERO) },
  };
}
