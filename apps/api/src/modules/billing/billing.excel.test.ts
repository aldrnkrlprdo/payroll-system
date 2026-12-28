import type { HourCategory } from '@payroll/shared';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { addStatementSheet, buildStatementWorkbook, hoursGroup, uniqueSheetName, type StatementExport } from './billing.excel.js';

describe('hoursGroup', () => {
  it('folds the 24 hour codes into the five summary columns', () => {
    const cases: Array<[HourCategory, string]> = [
      ['RWD', 'REGULAR WORK'],
      ['RWD_OT', 'REGULAR OT'],
      ['RWN', 'NS'],
      ['RWN_OT', 'NS-OT'],
      // A rest day counts as a regular day.
      ['RD', 'REGULAR WORK'],
      ['RDN_OT', 'NS-OT'],
      // Every holiday hour is a holiday hour.
      ['RHD', 'HOLIDAYS'],
      ['RHN_OT', 'HOLIDAYS'],
      ['SHD_OT', 'HOLIDAYS'],
      ['RDRHN', 'HOLIDAYS'],
      ['SHRDN_OT', 'HOLIDAYS'],
    ];
    for (const [category, group] of cases) expect(hoursGroup(category), category).toBe(group);
  });
});

describe('buildStatementWorkbook', () => {
  it('adds an Hours summary sheet with each guard and the detachment total', async () => {
    const line = (category: HourCategory, rendered: string) => ({ category, rendered, confirmed: rendered, wageRate: '0', agencyFeeRate: '0', wages: '0', agencyFee: '0' });
    const s: StatementExport = {
      company: { name: 'Agency', typeOfBusiness: 'Security' },
      statementNo: 'SOA-2026-0001',
      status: 'ISSUED',
      chargedTo: 'RSC - A201 - North Gate',
      periodLabel: '2026-11-01 to 2026-11-15',
      statementDate: '2026-11-15',
      dueDate: '2026-12-15',
      vatRate: '0',
      totals: { wagesTotal: '0', agencyFeeTotal: '0', vatAmount: '0', adjustments: '0', totalAmount: '0' },
      deductions: [],
      addOns: [],
      guards: [
        { name: 'Cruz, Ana', position: 'Guard', lines: [line('RWD', '80'), line('RWD_OT', '4'), line('RWN', '16'), line('RHD', '8'), line('SHN_OT', '2')] },
        { name: 'Reyes, Ben', position: 'Guard', lines: [line('RWN', '88'), line('RWN_OT', '6.5')] },
      ],
      signatories: [],
    };
    const wb = new ExcelJS.Workbook();
    const file = await buildStatementWorkbook(s);
    await wb.xlsx.load(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
    const ws = wb.getWorksheet('Hours summary')!;
    const row = (r: number) => (ws.getRow(r).values as unknown[]).slice(1);
    expect(ws.getCell(2, 2).value).toBe('RSC - A201 - North Gate');
    expect(row(6)).toEqual(['NAME', 'POSITION', 'REGULAR WORK', 'REGULAR OT', 'NS', 'NS-OT', 'HOLIDAYS', 'TOTAL']);
    expect(row(7)).toEqual(['Cruz, Ana', 'Guard', 80, 4, 16, 0, 10, 110]);
    expect(row(8)).toEqual(['Reyes, Ben', 'Guard', 0, 0, 88, 6.5, 0, 94.5]);
    expect(row(9)).toEqual(['TOTAL NO. OF HOURS', '2 guards', 80, 4, 104, 6.5, 10, 204.5]);
  });
});

describe('uniqueSheetName', () => {
  it('drops characters Excel rejects, keeps 31 characters, and numbers repeats', () => {
    const wb = new ExcelJS.Workbook();
    expect(uniqueSheetName(wb, 'North/Gate [A]: *?')).toBe('North-Gate -A-- --');
    const long = 'A very long detachment name that runs past the limit';
    const first = uniqueSheetName(wb, long);
    expect(first).toHaveLength(31);
    wb.addWorksheet(first);
    const second = uniqueSheetName(wb, long);
    expect(second).toHaveLength(31);
    expect(second.endsWith(' (2)')).toBe(true);
    wb.addWorksheet('Main Gate');
    expect(uniqueSheetName(wb, 'MAIN GATE')).toBe('MAIN GATE (2)');
  });
});

describe('addStatementSheet', () => {
  it('shows the hourly wage and agency fee rate of each category on every guard row', async () => {
    const line = (category: HourCategory, hours: string, wageRate: string, agencyFeeRate: string) => ({ category, rendered: hours, confirmed: hours, wageRate, agencyFeeRate, wages: '0', agencyFee: '0' });
    const s: StatementExport = {
      company: { name: 'Agency', typeOfBusiness: 'Security' },
      statementNo: null,
      status: 'DRAFT',
      chargedTo: 'RSC - North Gate',
      periodLabel: '2026-11-01 to 2026-11-15',
      statementDate: '2026-11-15',
      dueDate: '2026-12-15',
      vatRate: '0.12',
      totals: { wagesTotal: '0', agencyFeeTotal: '0', vatAmount: '0', adjustments: '0', totalAmount: '0' },
      deductions: [],
      addOns: [],
      guards: [
        { name: 'Cruz, Ana', position: 'Guard', lines: [line('RWD', '80', '80.63', '12.10'), line('RWD_OT', '4', '100.79', '15.12')] },
        { name: 'Reyes, Ben', position: 'Guard', lines: [line('RWD', '88', '80.63', '12.10')] },
      ],
      signatories: [],
    };
    const wb = new ExcelJS.Workbook();
    const ws = addStatementSheet(wb, s, 'North Gate');
    // Name, position, 2 rendered + total, 2 confirmed + total, then the rates.
    const rateCol = 9;
    expect(ws.getCell(8, rateCol).value).toBe('HOURLY RATE');
    expect(ws.getCell(10, rateCol).value).toBe('WAGES');
    expect(ws.getCell(10, rateCol + 1).value).toBe('AGENCY FEE');
    const rates = (r: number) => [0, 1, 2, 3].map((k) => ws.getCell(r, rateCol + k).value);
    expect(ws.getCell(11, 1).value).toBe('Cruz, Ana');
    expect(rates(11)).toEqual([80.63, 12.1, 100.79, 15.12]);
    // No OT hours, no OT rate.
    expect(rates(12)).toEqual([80.63, 12.1, null, null]);
    expect(ws.getCell(8, rateCol + 4).value).toBe('AMOUNT');
  });
});

describe('add-on rates on the statement', () => {
  it('lists amount add-ons before VAT and not the ones already in the lines', () => {
    const s: StatementExport = {
      company: { name: 'Agency', typeOfBusiness: 'Security' },
      statementNo: null,
      status: 'DRAFT',
      chargedTo: 'RSC - North Gate',
      periodLabel: '2026-11-01 to 2026-11-15',
      statementDate: '2026-11-15',
      dueDate: '2026-12-15',
      vatRate: '0.12',
      totals: { wagesTotal: '6000', agencyFeeTotal: '1200', vatAmount: '141.12', adjustments: '0', totalAmount: '7197.12' },
      deductions: [],
      addOns: [
        { name: 'Contract discount 2026', appliesTo: 'CONFIRMED_HOURS', type: 'DEDUCTION', percent: '7.00', amount: '-466.98' },
        { name: 'Volume rebate', appliesTo: 'AMOUNT', type: 'DEDUCTION', percent: '2.00', amount: '-144.00' },
        { name: 'Holiday surcharge', appliesTo: 'AMOUNT', type: 'ADD', percent: '1.50', amount: '106.92' },
      ],
      guards: [{ name: 'Cruz, Ana', position: 'Guard', lines: [{ category: 'RWD', rendered: '80', confirmed: '74.40', wageRate: '80.63', agencyFeeRate: '15', wages: '6000', agencyFee: '1200' }] }],
      signatories: [],
    };
    const ws = addStatementSheet(new ExcelJS.Workbook(), s, 'North Gate');
    const texts: Array<[string, unknown]> = [];
    ws.eachRow((row) => row.eachCell((cell, col) => {
      if (typeof cell.value === 'string') texts.push([cell.value, row.getCell(col + 2).value]);
    }));
    const order = texts.map(([t]) => t);
    const at = (t: string) => order.indexOf(t);
    expect(texts.find(([t]) => t === 'Less: Volume rebate (2%)')?.[1]).toBe(-144);
    expect(texts.find(([t]) => t === 'Add: Holiday surcharge (1.5%)')?.[1]).toBe(106.92);
    expect(at('Less: Volume rebate (2%)')).toBeLessThan(at('Plus: 12% VAT on Agency Fee'));
    // Hours and hourly-rate add-ons are already in the lines; the statement doesn't list them again.
    expect(order.some((t) => t.startsWith('Included above'))).toBe(false);
  });
});
