import { describe, expect, it } from 'vitest';
import { allowanceInForce, allowancesFor, EmployeeAllowanceInput, statutoryKeyOf, type OwnAllowance } from './allowances.js';
import type { AllowanceSetting } from './settings.js';

const rice: AllowanceSetting = { name: 'Rice', kind: 'EARNING', amount: '25.00', basis: 'PER_DAY', taxable: false, appliesTo: 'ALL', ids: [], method: 'FIXED', percentOf: 'GROSS', beforeTax: false };
const bond: AllowanceSetting = { name: 'Cash bond', kind: 'DEDUCTION', amount: '50.00', basis: 'PER_CUTOFF', taxable: false, appliesTo: 'POSITIONS', ids: [3], method: 'FIXED', percentOf: 'GROSS', beforeTax: false };
const post: AllowanceSetting = { name: 'Post', kind: 'EARNING', amount: '30.00', basis: 'PER_DAY', taxable: true, appliesTo: 'DETACHMENTS', ids: [7], method: 'FIXED', percentOf: 'GROSS', beforeTax: false };
const all = () => true;
const own = (o: Partial<OwnAllowance> & Pick<OwnAllowance, 'mode' | 'name'>): OwnAllowance => ({
  kind: 'EARNING',
  amount: '100.00',
  basis: 'PER_CUTOFF',
  taxable: true,
  ...o,
});

describe('EmployeeAllowanceInput', () => {
  const input = { mode: 'ADD', name: 'Transportation', kind: 'EARNING', amount: '100.00', basis: 'PER_CUTOFF', taxable: true, startDate: '2026-11-01' } as const;

  it('needs an amount and basis unless it leaves a Settings allowance out', () => {
    expect(EmployeeAllowanceInput.safeParse({ ...input, amount: '' }).success).toBe(false);
    expect(EmployeeAllowanceInput.safeParse({ ...input, basis: null }).success).toBe(false);
    expect(EmployeeAllowanceInput.parse({ mode: 'EXCLUDE', name: 'Rice', kind: 'EARNING', startDate: '2026-11-01' })).toMatchObject({ amount: null, basis: null, taxable: false });
  });

  it('keeps taxable only for an allowance, and the Until Date after the From Date', () => {
    expect(EmployeeAllowanceInput.parse({ ...input, kind: 'DEDUCTION' }).taxable).toBe(false);
    expect(EmployeeAllowanceInput.parse({ ...input, endDate: '' }).endDate).toBeNull();
    expect(EmployeeAllowanceInput.safeParse({ ...input, endDate: '2026-10-31' }).success).toBe(false);
  });

  it('is in force in a cut-off it overlaps', () => {
    expect(allowanceInForce({ startDate: '2026-11-10', endDate: null }, '2026-11-01', '2026-11-15')).toBe(true);
    expect(allowanceInForce({ startDate: '2026-10-01', endDate: '2026-10-31' }, '2026-11-01', '2026-11-15')).toBe(false);
  });
});

describe('allowancesFor', () => {
  it('pays the Settings allowances that apply when the employee has none of their own', () => {
    expect(allowancesFor([rice, bond], [], (a) => a.appliesTo === 'ALL')).toEqual([rice]);
  });

  it('pays an override in place of the Settings allowance, even one that does not apply', () => {
    const paid = allowancesFor([rice, bond], [own({ mode: 'OVERRIDE', name: 'cash bond', kind: 'DEDUCTION', amount: '20.00' })], (a) => a.appliesTo === 'ALL');
    expect(paid.map((a) => [a.name, a.amount])).toEqual([
      ['Rice', '25.00'],
      ['Cash bond', '20.00'],
    ]);
  });

  it('leaves out an excluded Settings allowance', () => {
    expect(allowancesFor([rice, bond], [own({ mode: 'EXCLUDE', name: 'Rice', amount: null, basis: null })], all)).toEqual([bond]);
  });

  it("adds the employee's own allowances after Settings", () => {
    const paid = allowancesFor([rice], [own({ mode: 'ADD', name: 'Transportation', taxable: false })], all);
    expect(paid.map((a) => a.name)).toEqual(['Rice', 'Transportation']);
    expect(paid[1]).toMatchObject({ amount: '100.00', basis: 'PER_CUTOFF', taxable: false, appliesTo: 'ALL' });
  });

  it("keeps an overridden detachment allowance to its detachments' days", () => {
    expect(allowancesFor([post], [own({ mode: 'OVERRIDE', name: 'Post', basis: 'PER_DAY', amount: '40.00' })], all)[0]).toMatchObject({
      amount: '40.00',
      appliesTo: 'DETACHMENTS',
      ids: [7],
    });
  });

  it('still pays an override of an allowance since taken off Settings', () => {
    expect(allowancesFor([], [own({ mode: 'OVERRIDE', name: 'Old allowance' }), own({ mode: 'EXCLUDE', name: 'Gone' })], all).map((a) => a.name)).toEqual([
      'Old allowance',
    ]);
  });
});

describe('government deductions on an employee', () => {
  const row = { kind: 'DEDUCTION', amount: '300.00', basis: 'PER_CUTOFF', startDate: '2026-11-01' } as const;
  it('overrides or leaves out SSS, PhilHealth and Pag-IBIG, but never adds one', () => {
    expect(statutoryKeyOf('pag-ibig')).toBe('pagibig');
    expect(statutoryKeyOf('Cash bond')).toBeUndefined();
    expect(EmployeeAllowanceInput.safeParse({ ...row, mode: 'OVERRIDE', name: 'SSS' }).success).toBe(true);
    expect(EmployeeAllowanceInput.safeParse({ ...row, mode: 'EXCLUDE', name: 'PhilHealth' }).success).toBe(true);
    expect(EmployeeAllowanceInput.safeParse({ ...row, mode: 'ADD', name: 'SSS' }).success).toBe(false);
    expect(EmployeeAllowanceInput.safeParse({ ...row, mode: 'OVERRIDE', name: 'SSS', basis: 'PER_DAY' }).success).toBe(false);
  });
});
