import { describe, expect, it } from 'vitest';
import { bocAccountProblem, bocFileName, bocName, bocPayrollFile, bocProductType } from './bankfile.js';

// The layout's sample: ABC Company paying Juan Dela Cruz 75,002.50 and Jose Vidal 75,000.00.
const sample = {
  batch: 1,
  companyCode: '0017',
  uploadDate: '2010-05-05',
  creditDate: '2010-05-10',
  motherAccount: '900020000017',
  companyName: 'ABC Company',
  credits: [
    { account: '900-20-000002-1', name: 'Juan Dela Cruz', centavos: 750025 },
    { account: '900200000034', name: 'Jose Vidal', centavos: 750000 },
  ],
};

describe('BOC payroll file', () => {
  it('reads the product type from the product code', () => {
    expect(bocProductType('900200000021')).toBe('S');
    expect(bocProductType('900020000017')).toBe('D');
    expect(bocProductType('900500000017')).toBeNull();
    expect(bocProductType('90020000002')).toBeNull();
  });

  it('says why an account cannot be credited', () => {
    expect(bocAccountProblem(null)).toBe('No bank account');
    expect(bocAccountProblem('1234')).toMatch(/12 digits/);
    expect(bocAccountProblem('900500000017')).toMatch(/savings or current/);
    expect(bocAccountProblem('900 20 000002 1')).toBeNull();
  });

  it('writes names in plain upper case, up to 40', () => {
    expect(bocName('  José  Peña  Jr. ')).toBe('JOSE PENA JR.');
    expect(bocName('x'.repeat(50))).toHaveLength(40);
  });

  it('names the file PYBOCmmdd_ccccbbb.txt', () => {
    expect(bocFileName(sample)).toBe('PYBOC0505_0017001.txt');
    expect(bocFileName({ ...sample, batch: 12 })).toBe('PYBOC0505_0017012.txt');
  });

  it('writes a 123-column header with the total, then a detail per credit', () => {
    const lines = bocPayrollFile(sample).split('\r\n');
    expect(lines.at(-1)).toBe('');
    const [header, juan, jose] = lines;
    for (const l of [header, juan, jose]) expect(l).toHaveLength(123);
    expect(header).toBe(
      '523' + '001' + '0017' + '05052010' + '05102010' + '000000000900020000017' + 'D' + 'ABC COMPANY'.padStart(40) + '000000001500025' + '0'.repeat(20),
    );
    // Account to 21, the employee's name right justified, the amount 15 with its centavos.
    expect(juan).toBe(
      '503' + '001' + '0017' + '05052010' + '05102010' + '000000000900200000021' + 'S' + 'JUAN DELA CRUZ'.padStart(40) + '000000000750025' + '0'.repeat(20),
    );
    expect(jose!.slice(26, 48)).toBe('000000000900200000034S');
    expect(jose!.slice(48, 88)).toBe('JOSE VIDAL'.padStart(40));
    // The amount and the twenty zeroes: 35 columns, the zeroes at 104-123.
    expect(jose!.slice(88, 103)).toBe('000000000750000');
    expect(jose!.slice(103)).toBe('0'.repeat(20));
  });

  it('refuses a bad company code, batch, amount or account', () => {
    expect(() => bocPayrollFile({ ...sample, companyCode: '17' })).toThrow(/company code/);
    expect(() => bocPayrollFile({ ...sample, batch: 1000 })).toThrow(/batch/);
    expect(() => bocPayrollFile({ ...sample, credits: [{ account: '900200000021', name: 'X', centavos: 0 }] })).toThrow(/above 0/);
    expect(() => bocPayrollFile({ ...sample, motherAccount: '900500000017' })).toThrow(/savings or current/);
  });
});
