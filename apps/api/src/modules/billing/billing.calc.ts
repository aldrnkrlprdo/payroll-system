import { dec, roundHours, roundMoney, type Dec } from '@payroll/payroll-engine';
import type { AddOnAppliesTo, AddOnType, BillingDeduction, HourCategory, StatementAddOn } from '@payroll/shared';

// Billing statement arithmetic, reconciled to the client's retail billing template (Sep 2026):
//  - wages      = confirmed hours × wage rate        (per guard and category, to the centavo)
//  - agency fee = rendered hours  × agency fee rate  (per guard and category, to the centavo)
//  - add-ons    = the client's dated contract terms, e.g. 7% off total confirmed hours; applied in the
//                 template's column order: rendered hours, confirmed hours, hourly rate, then amount
//  - VAT        = VAT rate × total agency fee (after amount add-ons)
//  - deduction  = its rate × its base (agency fee, wages, or both), e.g. 2% EWT on the agency fee
//  - total      = wages + agency fee + amount add-ons + VAT + adjustments − deductions

export interface BillingRate {
  detachmentId: number | null;
  positionId: number | null;
  category: HourCategory;
  wageRate: Dec;
  agencyFeeRate: Dec;
}

/** The most specific rate: detachment and position, then detachment, then position, then client-wide. */
export function pickRate(rates: readonly BillingRate[], detachmentId: number, positionId: number, category: HourCategory): BillingRate | null {
  const candidates = rates.filter(
    (r) => r.category === category && (r.detachmentId === null || r.detachmentId === detachmentId) && (r.positionId === null || r.positionId === positionId),
  );
  const score = (r: BillingRate) => (r.detachmentId !== null ? 2 : 0) + (r.positionId !== null ? 1 : 0);
  return candidates.sort((a, b) => score(b) - score(a))[0] ?? null;
}

/** Confirmed hours from the client's confirmation factor, e.g. 55.5 × 0.93 = 51.62. */
export function confirmedHours(rendered: Dec, factor: Dec): Dec {
  return roundHours(rendered.times(factor));
}

export function lineAmounts(rendered: Dec, confirmed: Dec, wageRate: Dec, agencyFeeRate: Dec): { wages: Dec; agencyFee: Dec } {
  return { wages: roundMoney(confirmed.times(wageRate)), agencyFee: roundMoney(rendered.times(agencyFeeRate)) };
}

export interface AddOn {
  detachmentId: number | null;
  name: string;
  appliesTo: AddOnAppliesTo;
  type: AddOnType;
  /** e.g. 7 for 7%. */
  percent: Dec;
}

const ADD_ON_ORDER: readonly AddOnAppliesTo[] = ['RENDERED_HOURS', 'CONFIRMED_HOURS', 'HOURLY_RATE', 'AMOUNT'];

/** What an add-on multiplies by: 0.93 for a 7% deduction, 1.05 for a 5% add. */
export function addOnFactor(a: Pick<AddOn, 'type' | 'percent'>): Dec {
  const p = a.percent.div(100);
  return a.type === 'DEDUCTION' ? dec(1).minus(p) : dec(1).plus(p);
}

/** The active add-ons for a detachment, one per field: its own before the client-wide one, in template order. */
export function pickAddOns(addOns: ReadonlyArray<AddOn & { isActive: boolean }>, detachmentId: number): AddOn[] {
  const active = addOns.filter((a) => a.isActive && (a.detachmentId === null || a.detachmentId === detachmentId));
  return ADD_ON_ORDER.flatMap((field) => {
    const forField = active.filter((a) => a.appliesTo === field);
    const pick = forField.find((a) => a.detachmentId !== null) ?? forField[0];
    if (!pick) return [];
    const { isActive: _, ...addOn } = pick;
    return [addOn];
  });
}

/** A line's hours and rates after the hours and hourly-rate add-ons. Amount add-ons apply to the totals. */
export function applyLineAddOns(
  line: { rendered: Dec; wageRate: Dec; agencyFeeRate: Dec },
  addOns: readonly AddOn[],
): { rendered: Dec; confirmed: Dec; wageRate: Dec; agencyFeeRate: Dec } {
  let { rendered, wageRate, agencyFeeRate } = line;
  const at = (field: AddOnAppliesTo) => addOns.filter((a) => a.appliesTo === field).map(addOnFactor);
  for (const f of at('RENDERED_HOURS')) rendered = roundHours(rendered.times(f));
  let confirmed = rendered;
  for (const f of at('CONFIRMED_HOURS')) confirmed = roundHours(confirmed.times(f));
  for (const f of at('HOURLY_RATE')) {
    wageRate = roundMoney(wageRate.times(f));
    agencyFeeRate = roundMoney(agencyFeeRate.times(f));
  }
  return { rendered, confirmed, wageRate, agencyFeeRate };
}

/** A statement's add-ons once confirmed hours were set by hand: the manual hours replace the confirmed-hours add-ons. */
export function afterManualConfirmed(addOns: readonly StatementAddOn[]): StatementAddOn[] {
  return addOns.filter((a) => a.appliesTo !== 'CONFIRMED_HOURS');
}

export function statementTotals(
  lines: ReadonlyArray<{ wages: Dec; agencyFee: Dec }>,
  vatRate: Dec,
  adjustments: Dec,
  deductions: readonly BillingDeduction[] = [],
  amountAddOns: readonly AddOn[] = [],
): {
  wagesTotal: Dec;
  agencyFeeTotal: Dec;
  addOns: Array<{ addOn: AddOn; amount: Dec }>;
  vatAmount: Dec;
  deductions: Array<BillingDeduction & { amount: Dec }>;
  deductionsTotal: Dec;
  totalAmount: Dec;
} {
  const wagesTotal = lines.reduce((n, l) => n.plus(l.wages), dec(0));
  const agencyFeeTotal = lines.reduce((n, l) => n.plus(l.agencyFee), dec(0));
  // Amount add-ons change wages and agency fee alike, one after another; VAT and deductions follow.
  let wages = wagesTotal;
  let fee = agencyFeeTotal;
  const addOns = amountAddOns
    .filter((a) => a.appliesTo === 'AMOUNT')
    .map((addOn) => {
      const f = addOnFactor(addOn).minus(1);
      const wageDelta = roundMoney(wages.times(f));
      const feeDelta = roundMoney(fee.times(f));
      wages = wages.plus(wageDelta);
      fee = fee.plus(feeDelta);
      return { addOn, amount: wageDelta.plus(feeDelta) };
    });
  const vatAmount = roundMoney(fee.times(vatRate));
  const base = { AGENCY_FEE: fee, WAGES: wages, WAGES_AND_FEE: wages.plus(fee) };
  const taken = deductions.map((x) => ({ ...x, amount: roundMoney(base[x.base].times(dec(x.rate))) }));
  const deductionsTotal = taken.reduce((n, x) => n.plus(x.amount), dec(0));
  const totalAmount = wages.plus(fee).plus(vatAmount).plus(roundMoney(adjustments)).minus(deductionsTotal);
  return { wagesTotal, agencyFeeTotal, addOns, vatAmount, deductions: taken, deductionsTotal, totalAmount };
}
