import { dec } from '@payroll/payroll-engine';
import { describe, expect, it } from 'vitest';
import type { AddOnAppliesTo } from '@payroll/shared';
import { addOnFactor, afterManualConfirmed, applyLineAddOns, confirmedHours, lineAmounts, pickAddOns, pickRate, statementTotals, type AddOn, type BillingRate } from './billing.calc.js';

// Golden values from the client's SAMPLE RETAIL BILLING TEMPLATE (RSC A201, Sep 1-15 2026).
const RATES: Record<string, [string, string]> = { RWD: ['92.85', '18.57'], RWD_OT: ['93.75', '18.75'], RWN: ['101.07', '20.21'], RWN_OT: ['103.13', '20.63'] };

function guard(rendered: Record<string, string>) {
  return Object.entries(rendered).map(([cat, hours]) => {
    const r = dec(hours);
    const c = confirmedHours(r, dec('0.93'));
    const [wage, fee] = RATES[cat]!;
    return { confirmed: c.toFixed(2), ...lineAmounts(r, c, dec(wage), dec(fee)) };
  });
}

describe('billing statement', () => {
  it('reproduces ALWAD: confirmed hours, wages on confirmed, agency fee on rendered', () => {
    const lines = guard({ RWD: '55.5', RWD_OT: '21', RWN: '0.5' });
    expect(lines.map((l) => l.confirmed)).toEqual(['51.62', '19.53', '0.47']);
    const t = statementTotals(lines, dec(0), dec(0));
    expect(t.wagesTotal.toFixed(2)).toBe('6671.36');
    expect(t.agencyFeeTotal.toFixed(2)).toBe('1434.50');
  });

  it('reproduces QUINZON (with night overtime)', () => {
    const t = statementTotals(guard({ RWD: '88', RWD_OT: '21', RWN_OT: '12' }), dec(0), dec(0));
    expect(t.wagesTotal.toFixed(2)).toBe('10580.71');
    expect(t.agencyFeeTotal.toFixed(2)).toBe('2275.47');
  });

  it('adds 12% VAT on the agency fee only (template totals)', () => {
    const t = statementTotals([{ wages: dec('173602.64'), agencyFee: dec('37332.48') }], dec('0.12'), dec(0));
    expect(t.vatAmount.toFixed(2)).toBe('4479.90');
    expect(t.totalAmount.toFixed(2)).toBe('215415.02');
  });

  it('takes each deduction off the total at its rate of its base', () => {
    const t = statementTotals([{ wages: dec('173602.64'), agencyFee: dec('37332.48') }], dec('0.12'), dec(0), [
      { name: '2% EWT', rate: '0.02', base: 'AGENCY_FEE' },
      { name: '1% of wages', rate: '0.01', base: 'WAGES' },
      { name: '0.5% of both', rate: '0.005', base: 'WAGES_AND_FEE' },
    ]);
    expect(t.deductions.map((x) => x.amount.toFixed(2))).toEqual(['746.65', '1736.03', '1054.68']);
    expect(t.deductionsTotal.toFixed(2)).toBe('3537.36');
    expect(t.totalAmount.toFixed(2)).toBe('211877.66');
  });

  it('picks the most specific rate', () => {
    const r = (detachmentId: number | null, positionId: number | null, wage: string): BillingRate => ({
      detachmentId,
      positionId,
      category: 'RWD',
      wageRate: dec(wage),
      agencyFeeRate: dec(1),
    });
    const rates = [r(null, null, '1'), r(null, 5, '2'), r(7, null, '3'), r(7, 5, '4'), r(8, 5, '9')];
    expect(pickRate(rates, 7, 5, 'RWD')?.wageRate.toFixed(0)).toBe('4');
    expect(pickRate(rates, 7, 6, 'RWD')?.wageRate.toFixed(0)).toBe('3');
    expect(pickRate(rates, 1, 5, 'RWD')?.wageRate.toFixed(0)).toBe('2');
    expect(pickRate(rates, 1, 6, 'RWD')?.wageRate.toFixed(0)).toBe('1');
    expect(pickRate(rates, 1, 6, 'RD')).toBeNull();
  });
});

describe('add-on rates', () => {
  const disc = (appliesTo: AddOnAppliesTo, percent = '7', detachmentId: number | null = null): AddOn => ({
    detachmentId,
    name: 'Contract discount',
    appliesTo,
    type: 'DEDUCTION',
    percent: dec(percent),
  });
  const line = (rendered: string) => ({ rendered: dec(rendered), wageRate: dec('92.85'), agencyFeeRate: dec('18.57') });

  it('factors: deduction 7% is 0.93, add 5% is 1.05', () => {
    expect(addOnFactor({ type: 'DEDUCTION', percent: dec(7) }).toFixed(2)).toBe('0.93');
    expect(addOnFactor({ type: 'ADD', percent: dec(5) }).toFixed(2)).toBe('1.05');
  });

  it('confirmed-hours deduction 7%: 55.5 h → 51.62 h, rendered unchanged', () => {
    const r = applyLineAddOns(line('55.5'), [disc('CONFIRMED_HOURS')]);
    expect([r.rendered.toFixed(2), r.confirmed.toFixed(2)]).toEqual(['55.50', '51.62']);
    expect([r.wageRate.toFixed(2), r.agencyFeeRate.toFixed(2)]).toEqual(['92.85', '18.57']);
  });

  it('rendered-hours deduction carries into confirmed hours', () => {
    const r = applyLineAddOns(line('55.5'), [disc('RENDERED_HOURS')]);
    expect([r.rendered.toFixed(2), r.confirmed.toFixed(2)]).toEqual(['51.62', '51.62']);
  });

  it('hourly-rate deduction 7% changes both rates', () => {
    const r = applyLineAddOns(line('8'), [disc('HOURLY_RATE')]);
    expect([r.wageRate.toFixed(2), r.agencyFeeRate.toFixed(2)]).toEqual(['86.35', '17.27']);
    expect(r.confirmed.toFixed(2)).toBe('8.00');
  });

  it('an add of 5% on confirmed hours: 10 h → 10.50 h', () => {
    const r = applyLineAddOns(line('10'), [{ ...disc('CONFIRMED_HOURS', '5'), type: 'ADD' }]);
    expect(r.confirmed.toFixed(2)).toBe('10.50');
  });

  it('100% deduction zeroes', () => {
    const r = applyLineAddOns(line('10'), [disc('CONFIRMED_HOURS', '100')]);
    expect(r.confirmed.toFixed(2)).toBe('0.00');
  });

  it('ignores amount add-ons on lines', () => {
    const r = applyLineAddOns(line('10'), [disc('AMOUNT')]);
    expect([r.rendered.toFixed(2), r.confirmed.toFixed(2), r.wageRate.toFixed(2)]).toEqual(['10.00', '10.00', '92.85']);
  });

  it('pickAddOns: detachment beats client-wide; ignores inactive', () => {
    const all = [
      { ...disc('CONFIRMED_HOURS', '7'), isActive: true },
      { ...disc('CONFIRMED_HOURS', '5', 3), isActive: true },
      { ...disc('AMOUNT', '2', 3), isActive: false },
    ];
    expect(pickAddOns(all, 3).map((a) => a.percent.toFixed(0))).toEqual(['5']);
    expect(pickAddOns(all, 4).map((a) => a.percent.toFixed(0))).toEqual(['7']);
  });

  it('pickAddOns ignores an inactive detachment add-on in favour of the active client-wide one', () => {
    const all = [
      { ...disc('CONFIRMED_HOURS', '7'), isActive: true },
      { ...disc('CONFIRMED_HOURS', '5', 3), isActive: false },
    ];
    expect(pickAddOns(all, 3).map((a) => a.percent.toFixed(0))).toEqual(['7']);
  });

  it('pickAddOns returns them in template order: rendered, confirmed, rate, amount', () => {
    const all = (['AMOUNT', 'HOURLY_RATE', 'CONFIRMED_HOURS', 'RENDERED_HOURS'] as const).map((a) => ({ ...disc(a), isActive: true }));
    expect(pickAddOns(all, 1).map((a) => a.appliesTo)).toEqual(['RENDERED_HOURS', 'CONFIRMED_HOURS', 'HOURLY_RATE', 'AMOUNT']);
  });

  it('statementTotals applies amount add-ons before VAT and deductions', () => {
    const t = statementTotals([{ wages: dec('10000'), agencyFee: dec('2000') }], dec('0.12'), dec(0), [{ name: 'EWT', rate: '0.02', base: 'AGENCY_FEE' }], [disc('AMOUNT')]);
    expect(t.addOns[0]!.amount.toFixed(2)).toBe('-840.00');
    expect(t.wagesTotal.toFixed(2)).toBe('10000.00');
    expect(t.vatAmount.toFixed(2)).toBe('223.20');
    expect(t.deductionsTotal.toFixed(2)).toBe('37.20');
    expect(t.totalAmount.toFixed(2)).toBe('11346.00');
  });
});

describe('manual confirmed hours', () => {
  it('drops the confirmed-hours add-ons from the statement, keeps the others', () => {
    const a = (appliesTo: AddOnAppliesTo) => ({ name: appliesTo, appliesTo, type: 'DEDUCTION' as const, percent: '7.00', amount: '-1.00' });
    expect(afterManualConfirmed([a('RENDERED_HOURS'), a('CONFIRMED_HOURS'), a('AMOUNT')]).map((x) => x.appliesTo)).toEqual(['RENDERED_HOURS', 'AMOUNT']);
  });
});
