import { describe, expect, it } from 'vitest';
import { AllowanceSetting, allowanceApplies, daysPerCutoff, clock12, SettingsInput, shiftBreaks, shiftChoice, shiftCodes, shiftLabel, shiftPaidHours, shiftRange, ShiftSetting, SssDeduction, STATUTORY_DEFAULTS, StatutoryDeduction } from './settings.js';

describe('shifts', () => {
  it('writes a shift as the DTR template offers it', () => {
    expect(['00:00', '06:15', '12:00', '18:45'].map(clock12)).toEqual(['12:00 AM', '6:15 AM', '12:00 PM', '6:45 PM']);
    expect(shiftLabel({ start: '18:00', end: '06:00' })).toBe('6:00 PM - 6:00 AM');
  });

  it('adds a range: 6AM-6PM every 15 minutes up to a noon start is 25 shifts', () => {
    const shifts = shiftRange({ start: '06:00', end: '18:00' }, 15, '12:00');
    expect(shifts).toHaveLength(25);
    expect(shifts.slice(0, 2)).toEqual([
      { start: '06:00', end: '18:00', breakMinutes: 0 },
      { start: '06:15', end: '18:15', breakMinutes: 0 },
    ]);
    expect(shifts.at(-1)).toEqual({ start: '12:00', end: '00:00', breakMinutes: 0 });
  });

  it('carries a range past midnight', () => {
    expect(shiftRange({ start: '18:00', end: '06:00' }, 180, '00:00')).toEqual([
      { start: '18:00', end: '06:00', breakMinutes: 0 },
      { start: '21:00', end: '09:00', breakMinutes: 0 },
      { start: '00:00', end: '12:00', breakMinutes: 0 },
    ]);
    expect(shiftRange({ start: '06:00', end: '18:00' }, 0, '12:00')).toEqual([]);
  });

  it('leaves the break out of the hours a shift pays', () => {
    expect(shiftPaidHours({ start: '09:00', end: '18:00', breakMinutes: 60 })).toBe(8);
    expect(shiftPaidHours({ start: '18:00', end: '06:00', breakMinutes: 0 })).toBe(12);
    expect(shiftRange({ start: '08:00', end: '17:00', breakMinutes: 60 }, 60, '09:00').map((s) => s.breakMinutes)).toEqual([60, 60]);
    expect(ShiftSetting.parse({ start: '09:00', end: '18:00' }).breakMinutes).toBe(0);
    expect(ShiftSetting.safeParse({ start: '09:00', end: '10:00', breakMinutes: 60 }).success).toBe(false);
    expect([...shiftBreaks([{ start: '06:00', end: '18:00', breakMinutes: 0 }, { start: '09:00', end: '18:00', breakMinutes: 60 }])]).toEqual([['09:00-18:00', 60]]);
  });

  it('refuses the same shift twice', () => {
    const base = { company: { name: 'X' }, payroll: { hoursPerDay: 8, cutoffsPerYear: 24, firstCutoffEndDay: 15 }, billing: { vatRate: '0.12' }, signatories: [], loanTypes: [] };
    const twice = SettingsInput.safeParse({ ...base, shifts: [{ start: '06:00', end: '18:00' }, { start: '06:00', end: '18:00' }] });
    expect(twice.success).toBe(false);
    expect(SettingsInput.safeParse({ ...base, shifts: [{ start: '06:00', end: '18:00' }] }).success).toBe(true);
  });

  it('takes an optional code, unique when given', () => {
    const base = { company: { name: 'X' }, payroll: { hoursPerDay: 8, cutoffsPerYear: 24, firstCutoffEndDay: 15 }, billing: { vatRate: '0.12' }, signatories: [], loanTypes: [] };
    const day = { start: '06:00', end: '18:00' };
    const night = { start: '18:00', end: '06:00' };
    expect(SettingsInput.safeParse({ ...base, shifts: [{ ...day, code: 'D' }, { ...night, code: 'N' }] }).success).toBe(true);
    expect(SettingsInput.safeParse({ ...base, shifts: [{ ...day, code: '' }, { ...night, code: '' }] }).success).toBe(true);
    expect(SettingsInput.safeParse({ ...base, shifts: [{ ...day, code: 'D' }, { ...night, code: 'd' }] }).success).toBe(false);
  });

  it('lists a shift in the DTR template with its code first', () => {
    expect(shiftChoice({ code: 'D1', start: '06:00', end: '18:00' })).toBe('D1 (6:00 AM - 6:00 PM)');
    expect(shiftChoice({ start: '06:00', end: '18:00' })).toBe('6:00 AM - 6:00 PM');
    expect([...shiftCodes([{ code: 'D1', start: '06:00', end: '18:00', breakMinutes: 0 }, { start: '18:00', end: '06:00', breakMinutes: 0 }])]).toEqual([
      ['d1', { start: '06:00', end: '18:00' }],
    ]);
  });
});

describe('allowances', () => {
  const allowance = { name: 'Rice', kind: 'EARNING', amount: '25.00', basis: 'PER_DAY', taxable: false } as const;
  const employee = { id: 7, positionId: 2, detachmentIds: [10, 11] };

  it('applies to everyone, or only to the positions, detachments or employees listed', () => {
    expect(allowanceApplies({ ...allowance, appliesTo: 'ALL', ids: [] }, employee)).toBe(true);
    expect(allowanceApplies({ ...allowance, appliesTo: 'POSITIONS', ids: [2] }, employee)).toBe(true);
    expect(allowanceApplies({ ...allowance, appliesTo: 'POSITIONS', ids: [3] }, employee)).toBe(false);
    expect(allowanceApplies({ ...allowance, appliesTo: 'DETACHMENTS', ids: [11] }, employee)).toBe(true);
    expect(allowanceApplies({ ...allowance, appliesTo: 'DETACHMENTS', ids: [12] }, employee)).toBe(false);
    expect(allowanceApplies({ ...allowance, appliesTo: 'EMPLOYEES', ids: [7] }, employee)).toBe(true);
    expect(allowanceApplies({ ...allowance, appliesTo: 'EMPLOYEES', ids: [8] }, employee)).toBe(false);
  });

  it('needs someone picked unless it is for all employees', () => {
    expect(AllowanceSetting.safeParse({ ...allowance, appliesTo: 'POSITIONS', ids: [] }).success).toBe(false);
    expect(AllowanceSetting.safeParse({ ...allowance, appliesTo: 'ALL', ids: [] }).success).toBe(true);
    expect(AllowanceSetting.safeParse({ ...allowance, amount: '0', appliesTo: 'ALL' }).success).toBe(false);
  });
});

describe('daysPerCutoff', () => {
  it('splits 26 days a month by pay frequency', () => {
    expect(daysPerCutoff(26, 'SEMI_MONTHLY')).toBe(13);
    expect(daysPerCutoff(26, 'MONTHLY')).toBe(26);
    expect(daysPerCutoff(26, 'WEEKLY')).toBe(6);
  });
});

describe('statutory deductions', () => {
  it('checks each share by its method, a blank one being none', () => {
    const ok = StatutoryDeduction.safeParse({ enabled: true, method: 'PERCENT', percentOf: 'BASIC', employee: '4.5', employer: '', beforeTax: true });
    expect(ok.success).toBe(true);
    const over = StatutoryDeduction.safeParse({ enabled: true, method: 'PERCENT', percentOf: 'BASIC', employee: '120', employer: '1', beforeTax: true });
    expect(over.success).toBe(false);
    const fixed = SssDeduction.safeParse({ ...STATUTORY_DEFAULTS.sss, method: 'FIXED', employee: '500.555' });
    expect(fixed.success).toBe(false);
  });

  it('keeps a percentage deduction per cut-off, and an allowance fixed and after tax', () => {
    const base = { name: 'X', amount: '2', basis: 'PER_DAY', taxable: true, appliesTo: 'ALL', ids: [] } as const;
    const ded = AllowanceSetting.parse({ ...base, kind: 'DEDUCTION', method: 'PERCENT', beforeTax: true });
    expect(ded).toMatchObject({ basis: 'PER_CUTOFF', taxable: false, beforeTax: true });
    const earning = AllowanceSetting.parse({ ...base, kind: 'EARNING', method: 'PERCENT', beforeTax: true });
    expect(earning).toMatchObject({ method: 'FIXED', beforeTax: false, basis: 'PER_DAY' });
  });
});
