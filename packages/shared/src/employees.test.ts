import { describe, expect, it } from 'vitest';
import { EmployeeInput, isOfficer, licenseAlert, monthlyToDaily, normalizeEmployeeNo } from './employees.js';

describe('licenseAlert', () => {
  it('flags a license that has expired or expires within 3 months', () => {
    expect(licenseAlert(null, '2026-11-09')).toBeNull();
    expect(licenseAlert('2026-11-08', '2026-11-09')).toBe('EXPIRED');
    expect(licenseAlert('2026-11-09', '2026-11-09')).toBe('EXPIRING');
    expect(licenseAlert('2027-02-09', '2026-11-09')).toBe('EXPIRING');
    expect(licenseAlert('2027-02-10', '2026-11-09')).toBeNull();
  });
});

describe('officers', () => {
  it('matches an employee number in any format', () => {
    expect(normalizeEmployeeNo('00001')).toBe('1');
    expect(normalizeEmployeeNo(' 0010 ')).toBe('10');
    expect(normalizeEmployeeNo('emp-0002')).toBe('EMP-2');
  });

  it('treats only Active employees on the list as officers', () => {
    const list = ['1', '2', '10'];
    expect(isOfficer({ employeeNo: '00001', status: 'ACTIVE' }, list)).toBe(true);
    expect(isOfficer({ employeeNo: '00010', status: 'ACTIVE' }, list)).toBe(true);
    expect(isOfficer({ employeeNo: '00100', status: 'ACTIVE' }, list)).toBe(false);
    expect(isOfficer({ employeeNo: '00002', status: 'ON_LEAVE' }, list)).toBe(false);
    expect(isOfficer({ employeeNo: null, status: 'ACTIVE' }, list)).toBe(false);
  });
});

describe('monthlyToDaily', () => {
  it('divides a monthly salary by the days a month, to the centavo', () => {
    expect(monthlyToDaily(26000, 26)).toBe(1000);
    expect(monthlyToDaily(20000, 26)).toBe(769.23);
  });
});

describe('contractual employees', () => {
  const base = { lastName: 'Cruz', firstName: 'Juan', positionId: 1, status: 'ACTIVE', payFrequency: 'SEMI_MONTHLY', rateType: 'AREA_MINIMUM' };
  it('takes the deductions added to a contractual, and leaves them as they are when left out', () => {
    expect(EmployeeInput.parse({ ...base, contractualDeductions: ['SSS', 'TAX'] }).contractualDeductions).toEqual(['SSS', 'TAX']);
    expect(EmployeeInput.parse(base).contractualDeductions).toBeUndefined();
    expect(EmployeeInput.safeParse({ ...base, contractualDeductions: ['LOANS'] }).success).toBe(false);
  });
});
