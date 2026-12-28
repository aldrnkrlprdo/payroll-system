import { describe, expect, it } from 'vitest';
import { AGENCY_DEDUCT_ON, DEDUCTED_LOAN_STATUSES, EmployeeInput, LoanInput, loanName, loanUntilDate } from './employees.js';
import { SettingsInput } from './settings.js';

const loan = {
  agency: 'SSS',
  type: 'Salary loan',
  status: 'ACTIVE',
  grantedDate: '2025-12-15',
  amortization: '500.00',
  deductOn: 'FIRST',
  startDate: '2026-01-01',
  endDate: null,
} as const;
const issues = (input: unknown) => {
  const r = LoanInput.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('LoanInput', () => {
  it('accepts an ongoing active loan', () => {
    expect(issues(loan)).toEqual([]);
  });

  it('deducts only active loans', () => {
    expect(DEDUCTED_LOAN_STATUSES).toEqual(['ACTIVE']);
  });

  it('deducts SSS loans on the 10th payroll and Pag-IBIG loans on the 25th', () => {
    expect(AGENCY_DEDUCT_ON).toEqual({ SSS: 'SECOND', PAGIBIG: 'FIRST' });
  });

  it('keeps the Until Date on or after the From Date', () => {
    expect(issues({ ...loan, endDate: '2025-12-31' })).toEqual(['endDate: Before the From Date']);
    expect(issues({ ...loan, endDate: '2026-01-01' })).toEqual([]);
  });

  it('needs the granted date', () => {
    expect(issues({ ...loan, grantedDate: undefined })).toEqual(['grantedDate: Select the granted date']);
    expect(issues({ ...loan, grantedDate: '' })).toEqual(['grantedDate: Select the granted date']);
  });

  it('keeps the granted date on or before the From Date', () => {
    expect(issues({ ...loan, grantedDate: '2026-01-02' })).toEqual(['grantedDate: After the From Date']);
    expect(issues({ ...loan, grantedDate: '2025-12-10' })).toEqual([]);
  });

  it('needs a loan type', () => {
    expect(issues({ ...loan, type: ' ' })).toEqual(['type: Select the loan type']);
  });
});

describe('loan types in Settings', () => {
  const settings = (loanTypes: Array<{ agency: string; name: string }>) =>
    SettingsInput.safeParse({
      company: { name: 'X' },
      payroll: { hoursPerDay: 8, cutoffsPerYear: 24, firstCutoffEndDay: 15 },
      billing: { vatRate: '0.12' },
      signatories: [],
      loanTypes,
    });

  it('allows the same name for different agencies', () => {
    expect(settings([{ agency: 'SSS', name: 'Calamity loan' }, { agency: 'PAGIBIG', name: 'Calamity loan' }]).success).toBe(true);
  });

  it('flags a repeated name within an agency, ignoring case', () => {
    const r = settings([{ agency: 'SSS', name: 'Salary loan' }, { agency: 'SSS', name: 'salary LOAN ' }]);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join('.'))).toEqual(['loanTypes.1.name']);
  });
});

describe('EmployeeInput daily rate', () => {
  const employee = { lastName: 'Cruz', firstName: 'Juan', positionId: 1, status: 'ACTIVE', payFrequency: 'SEMI_MONTHLY' } as const;

  // The form keeps an empty daily rate while the area minimum wage is selected.
  it('takes an empty daily rate on the area minimum wage', () => {
    const r = EmployeeInput.safeParse({ ...employee, rateType: 'AREA_MINIMUM', dailyRate: '' });
    expect(r.success && r.data.dailyRate).toBe(null);
  });

  it('still checks a fixed daily rate', () => {
    expect(EmployeeInput.safeParse({ ...employee, rateType: 'FIXED_DAILY', dailyRate: '695.5' }).success).toBe(true);
    expect(EmployeeInput.safeParse({ ...employee, rateType: 'FIXED_DAILY', dailyRate: 'abc' }).success).toBe(false);
    expect(EmployeeInput.safeParse({ ...employee, rateType: 'ABOVE_MINIMUM', dailyRate: '750.00' }).success).toBe(false);
  });
});

describe('loanUntilDate', () => {
  it('ends the day before the same date 24 months later', () => {
    expect(loanUntilDate('2026-01-01')).toBe('2027-12-31');
    expect(loanUntilDate('2026-10-16')).toBe('2028-10-15');
    expect(loanUntilDate('2026-03-01')).toBe('2028-02-29'); // 2028 is a leap year
  });

  it('moves a day past the month end back to it', () => {
    expect(loanUntilDate('2028-02-29')).toBe('2030-02-27');
    expect(loanUntilDate('2026-01-31', 1)).toBe('2026-02-27');
  });

  it('takes another term', () => {
    expect(loanUntilDate('2026-01-01', 36)).toBe('2028-12-31');
  });
});

it('names a loan with its agency', () => {
  expect(loanName('PAGIBIG', 'Multi-purpose loan')).toBe('Pag-IBIG Multi-purpose loan');
});
