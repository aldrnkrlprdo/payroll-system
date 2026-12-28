import { BILLING_SUMMARY_HEADINGS, HourCategory } from '@payroll/shared';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { parseSummaryDay, parseZenHoursRow, readDtrWorkbook } from './dtr.sheet.js';
import { buildSummaryReport, buildTemplate, buildZenHoursReport, buildZenHoursTemplate, type ReportRow } from './dtr.workbooks.js';

const period = { startDate: '2026-09-16', endDate: '2026-09-30' };

async function load(data: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ArrayBuffer);
  return wb.getWorksheet('DTR')!;
}

describe('buildTemplate', () => {
  const guards = [
    { employeeNo: 'EX-001', name: 'DELA CRUZ, JUAN', position: 'Security Guard', from: '2026-01-01', to: null },
    { employeeNo: 'EX-002', name: 'SANTOS, ANA', position: 'Security Guard', from: '2026-09-20', to: null },
  ];

  it('lists each guard under the cut-off dates and shades days outside the assignment', async () => {
    const data = await buildTemplate({ title: 'DTR SUMMARY — Mall A', period, shifts: { day: '07:00', night: '19:00' }, guards });
    const ws = await load(data);
    expect([2, 3, 4, 5].map((c) => ws.getCell(2, c).value)).toEqual(['Employee ID', 'Name', 'Shift Schedule', 'Position']);
    expect(ws.getCell(2, 6).value).toBe('WED');
    expect(ws.getCell(3, 6).value).toEqual(new Date(Date.UTC(2026, 8, 16)));
    expect(ws.getCell(3, 6 + 14 * 2).value).toEqual(new Date(Date.UTC(2026, 8, 30)));
    expect([ws.getCell(4, 6).value, ws.getCell(4, 7).value]).toEqual(['RG', 'OT']);
    expect([ws.getCell(5, 2).value, ws.getCell(6, 2).value]).toEqual(['EX-001', 'EX-002']);
    // EX-002 starts on the 20th: the 16th is shaded, the 20th isn't.
    const shade = (r: number, c: number) => (ws.getCell(r, c).fill as ExcelJS.FillPattern).fgColor?.argb;
    expect(shade(6, 6)).toBe('FFD9D9D9');
    expect(shade(6, 6 + 4 * 2)).not.toBe('FFD9D9D9');
    expect(ws.getCell(5, 4).dataValidation).toMatchObject({ type: 'list', formulae: ['Lists!$A$1:$A$2'] });
    const lists = ws.workbook.getWorksheet('Lists')!;
    expect(lists.state).toBe('hidden');
    expect(lists.getColumn(1).values.slice(1)).toEqual(['Day', 'Night']);
  });

  it('offers the shifts in Settings, and reads the one picked from its start', async () => {
    const shiftLabels = ['6:00 AM - 6:00 PM', '6:15 AM - 6:15 PM', '12:00 PM - 12:00 AM'];
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildTemplate({ title: 'DTR SUMMARY', period, shiftLabels, guards })) as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('DTR')!;
    expect(ws.getCell(5, 4).dataValidation).toMatchObject({ formulae: ['Lists!$A$1:$A$3'] });
    expect(wb.getWorksheet('Lists')!.getColumn(1).values.slice(1)).toEqual(shiftLabels);
    ws.getCell(5, 4).value = '6:15 AM - 6:15 PM';
    ws.getCell(5, 6).value = 8;
    // Not offered any more, but a file filled in before still reads.
    ws.getCell(6, 4).value = '12:00 PM - 12:00 AM - Reliever';
    ws.getCell(6, 6 + 4 * 2).value = 8;
    const sheet = await readDtrWorkbook(Buffer.from(await wb.xlsx.writeBuffer()), { period });
    expect(sheet.rows.map((r) => [r.employeeNo, r.timeIn, r.timeOut])).toEqual([
      ['EX-001', '06:15', '14:15'],
      ['EX-002', '12:00', '20:00'],
    ]);
    expect(sheet.rows[1]!.isReliever).toBe(true);
  });

  it('explains entering leave with the leave codes in Settings', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      (await buildTemplate({
        title: 'DTR',
        guards: [],
        leave: { codes: [{ code: 'VL', name: 'Vacation leave' }, { code: 'SL', name: 'Sick leave' }], hoursPerDay: 8 },
      })) as unknown as ArrayBuffer,
    );
    const lines = wb.getWorksheet('Instructions')!.getColumn(1).values.map(String);
    expect(lines).toContain('Leave');
    expect(lines.some((l) => l.includes('VL  →  Vacation leave, a whole day (8 hours)'))).toBe(true);
    expect(lines.some((l) => l.includes('VL = Vacation leave, SL = Sick leave'))).toBe(true);
  });

  it("states the detachment's shift times in the instructions", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildTemplate({ title: 'DTR SUMMARY', period, shifts: { day: '07:00', night: '19:00' }, guards })) as unknown as ArrayBuffer);
    const lines = wb.getWorksheet('Instructions')!.getColumn(1).values.map(String);
    expect(lines.some((l) => l.includes('the Day shift starts at 07:00 and the Night shift at 19:00'))).toBe(true);
  });

  it('reads back what is filled in, ignoring the total rows', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildTemplate({ title: 'DTR SUMMARY — Mall A', period, guards })) as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('DTR')!;
    ws.getCell(5, 4).value = 'Day';
    ws.getCell(5, 6).value = 8;
    ws.getCell(5, 7).value = 4;
    ws.getCell(6, 4).value = 'Night';
    ws.getCell(6, 6 + 4 * 2).value = 8;
    const sheet = await readDtrWorkbook(Buffer.from(await wb.xlsx.writeBuffer()), { period });
    expect(sheet.layout).toBe('summary');
    expect(sheet.rows.map((r) => [r.employeeNo, r.workDate, r.timeIn, r.timeOut, r.issues.length])).toEqual([
      ['EX-001', '2026-09-16', '06:00', '18:00', 0],
      ['EX-002', '2026-09-20', '18:00', '02:00', 0],
    ]);
  });
});

describe('buildSummaryReport', () => {
  const guard = { employeeNo: 'EX-001', employeeName: 'DELA CRUZ, JUAN', shiftSchedule: 'Day' };
  const staged = (date: string, regularHours: unknown, overtimeHours: unknown, extra: ReportRow['issues'] = []): ReportRow => {
    const row = parseSummaryDay(5, { ...guard, date, regularHours, overtimeHours } as Parameters<typeof parseSummaryDay>[1]);
    if (!row || row === 'off') throw new Error('expected a row');
    return { rowNumber: row.rowNumber, raw: row.raw, issues: [...row.issues, ...extra] };
  };

  it('marks problem cells and can be uploaded again as it is', async () => {
    const notAssigned = { field: 'employeeNo' as const, message: 'Not assigned to Mall A on this date (reliever?)', severity: 'warning' as const };
    const rows = [staged('2026-09-16', 8, 4), staged('2026-09-17', '8hrs', 4, [notAssigned])];
    const data = await buildSummaryReport({ title: 'DTR check — Mall A — 2026-09B', period, rows });

    const ws = await load(data);
    const issues = ws.getCell(5, 6 + 15 * 2 + 4).value as string;
    expect(issues).toContain('"8hrs" is not a number of hours (Sep 17)');
    expect(issues).toContain('Not assigned to Mall A on this date (reliever?) (Sep 17)');
    expect((ws.getCell(5, 8).fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FFF8D7DA');
    expect(ws.getCell(5, 8).note).toBe('"8hrs" is not a number of hours');
    expect((ws.getCell(5, 2).fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FFFFF3CD');

    const sheet = await readDtrWorkbook(data, { period });
    expect(sheet.rows.map((r) => [r.workDate, r.raw.regularHours, r.raw.overtimeHours, r.issues.map((i) => i.field)])).toEqual([
      ['2026-09-16', '8', '4', []],
      ['2026-09-17', '8hrs', '4', ['regularHours']],
    ]);
  });
});

describe('Zen Hours', () => {
  const cats = HourCategory.options;
  const col = (c: HourCategory) => 4 + cats.indexOf(c);

  it('lists the guards under the billing summary headings and reads back what is filled in', async () => {
    const guards = [
      { employeeNo: 'EX-001', name: 'ALWAD, RONALD', position: 'Security Guard' },
      { employeeNo: 'EX-002', name: 'PASCUA, JOEL', position: 'Security Guard' },
    ];
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildZenHoursTemplate({ title: 'ZEN HOURS — Mall A', guards })) as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('Zen Hours')!;
    expect([1, 2, 3].map((c) => ws.getCell(2, c).value)).toEqual(['Employee ID', 'NAME', 'POSITION']);
    expect(ws.getCell(3, 4).value).toBe('REGULAR WORK DAY');
    expect([ws.getCell(4, col('RWD')).value, ws.getCell(4, col('SHD_OT')).value, ws.getCell(4, col('RDN_OT')).value]).toEqual(['RWD', 'RD/SH/LHD-OT', 'RDN-OT']);
    expect([ws.getCell(5, 1).value, ws.getCell(6, 2).value]).toEqual(['EX-001', 'PASCUA, JOEL']);

    ws.getCell(5, col('RWD')).value = 3.5;
    ws.getCell(5, col('RWN_OT')).value = 5;
    ws.getCell(6, col('SHRD')).value = 8;
    const sheet = await readDtrWorkbook(Buffer.from(await wb.xlsx.writeBuffer()), { period });
    expect(sheet.layout).toBe('zenHours');
    expect(sheet.rows.map((r) => [r.employeeNo, r.raw.RWD, r.raw.RWN_OT, r.raw.SHRD, r.issues.length])).toEqual([
      ['EX-001', '3.5', '5', undefined, 0],
      ['EX-002', undefined, undefined, '8', 0],
    ]);
  });

  /** The client's billing summary: rendered hours, then confirmed hours and rates under the same headings. */
  async function billingSummary() {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Billing Summary');
    ws.getCell('A1').value = 'Type of Business:';
    ws.getCell('B1').value = 'SECURITY AGENCY';
    ws.mergeCells('A5:A8');
    ws.getCell('A5').value = 'NAME';
    ws.mergeCells('B5:B8');
    ws.getCell('B5').value = 'POSITION';
    const rendered = 3;
    const confirmed = rendered + cats.length + 1;
    for (const [start, heading] of [[rendered, 'TOTAL RENDERED HOURS'], [confirmed, 'TOTAL CONFIRMED HOURS']] as const) {
      ws.getCell(5, start).value = heading;
      cats.forEach((c, i) => {
        ws.mergeCells(7, start + i, 8, start + i);
        // As written on the client's file, with a stray space.
        ws.getCell(7, start + i).value = c === 'SHD_OT' ? 'RD/SH/ LHD-OT' : BILLING_SUMMARY_HEADINGS[c];
      });
    }
    ws.getCell(7, confirmed - 1).value = 'NO. REQ';
    ws.getCell(8, confirmed + cats.length).value = 'WAGES';
    const guard = (r: number, name: string, hours: number[]) => {
      ws.getCell(r, 1).value = name;
      ws.getCell(r, 2).value = 'GUARD';
      cats.forEach((_, i) => {
        ws.getCell(r, rendered + i).value = hours[i] ?? 0;
        ws.getCell(r, confirmed + i).value = Math.round((hours[i] ?? 0) * 93) / 100;
      });
    };
    guard(9, 'ALWAD, RONALD', [3.5, 0.22, 3, 5]);
    guard(10, 'ARIENDA, MARK', []);
    guard(11, 'PASCUA, JOEL', [67.66, 20.24, 42, 70]);
    ws.getCell(12, 1).value = 'ADJUSTMENTS';
    ws.getCell(13, 1).value = 'TOTAL NO. OF HOURS';
    ws.getCell(13, rendered).value = 71.16;
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  it("reads the client's billing summary as it is: rendered hours only, guards by name", async () => {
    const sheet = await readDtrWorkbook(await billingSummary(), { period });
    expect(sheet.layout).toBe('zenHours');
    expect(sheet.skipped).toBe(1);
    expect(sheet.rows.map((r) => [r.rowNumber, r.employeeNo, r.raw])).toEqual([
      [9, null, { employeeName: 'ALWAD, RONALD', position: 'GUARD', RWD: '3.5', RWD_OT: '0.22', RWN: '3', RWN_OT: '5' }],
      [11, null, { employeeName: 'PASCUA, JOEL', position: 'GUARD', RWD: '67.66', RWD_OT: '20.24', RWN: '42', RWN_OT: '70' }],
    ]);
  });

  it('marks problem cells in the check report, which can be uploaded again as it is', async () => {
    const staged = (rowNumber: number, cells: Parameters<typeof parseZenHoursRow>[1], extra: ReportRow['issues'] = []): ReportRow => {
      const row = parseZenHoursRow(rowNumber, cells);
      if (!row || row === 'none') throw new Error('expected a row');
      return { rowNumber, raw: row.raw, issues: [...row.issues, ...extra] };
    };
    const ambiguous = { field: 'employeeName' as const, message: '"SANTOS, ANA" matches 2 employees. Add the Employee ID.', severity: 'error' as const };
    const rows = [
      staged(5, { employeeNo: 'EX-001', employeeName: 'ALWAD, RONALD', position: 'GUARD', hours: { RWD: 3.5, RWN: '3 hrs' } }),
      staged(6, { employeeNo: null, employeeName: 'SANTOS, ANA', position: 'GUARD', hours: { RD: 8 } }, [ambiguous]),
    ];
    const wb = new ExcelJS.Workbook();
    const data = await buildZenHoursReport({ title: 'DTR check — Mall A — 2026-09B', rows });
    await wb.xlsx.load(data as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('Zen Hours')!;
    const issues = cats.length + 5;
    expect((ws.getCell(5, col('RWN')).fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FFF8D7DA');
    expect(ws.getCell(5, col('RWN')).note).toBe('"3 hrs" is not a number of hours');
    expect(ws.getCell(6, issues).value).toBe(ambiguous.message);
    expect((ws.getCell(6, 2).fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FFF8D7DA');

    const sheet = await readDtrWorkbook(data, { period });
    expect(sheet.rows.map((r) => [r.employeeNo, r.raw.employeeName, r.raw.RWD, r.raw.RWN, r.raw.RD])).toEqual([
      ['EX-001', 'ALWAD, RONALD', '3.5', '3 hrs', undefined],
      [null, 'SANTOS, ANA', undefined, undefined, '8'],
    ]);
  });
});

describe('Zen Hours from another system', () => {
  it('reads other headings and a name split over Last, First and Middle columns', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Timesheet');
    ws.addRow(['Emp Code', 'Surname', 'Given Name', 'M.I.', 'Designation', 'RWD', 'RWD-OT', 'RWN', 'RWN-OT']);
    ws.addRow(['A429-001', 'Dela Cruz', 'Juan', 'P', 'SG', 8, 2, 0, 0]);
    ws.addRow([null, 'Santos', 'Ana', null, 'LG', 0, 0, 12, 0]);
    const sheet = await readDtrWorkbook(Buffer.from(await wb.xlsx.writeBuffer()), { period });
    expect(sheet.rows.map((r) => [r.employeeNo, r.raw.employeeName, r.raw.position, r.raw.RWD, r.raw.RWN])).toEqual([
      ['A429-001', 'Dela Cruz, Juan P', 'SG', '8', undefined],
      [null, 'Santos, Ana', 'LG', undefined, '12'],
    ]);
  });
});
