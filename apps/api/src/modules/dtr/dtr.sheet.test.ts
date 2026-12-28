import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  parseRow,
  parseSummaryDay,
  parseZenHoursRow,
  readDate,
  readDayHeading,
  readDtrWorkbook,
  readHours,
  readLeaveMark,
  readSchedule,
  readTime,
  readYesNo,
  SheetError,
  shiftMinutes,
} from './dtr.sheet.js';

/** An Excel time-of-day value as ExcelJS returns it for a time-formatted cell. */
const excelTime = (h: number, m: number) => new Date(Date.UTC(1899, 11, 30, h, m));

describe('readDate', () => {
  it('reads Excel dates and serial numbers', () => {
    expect(readDate(new Date(Date.UTC(2026, 9, 1)))).toBe('2026-10-01');
    expect(readDate(46296)).toBe('2026-10-01');
  });

  it('reads text dates, month first', () => {
    expect(readDate('2026-10-01')).toBe('2026-10-01');
    expect(readDate('10/01/2026')).toBe('2026-10-01');
    expect(readDate('1/9/2026')).toBe('2026-01-09');
    expect(readDate('01-Oct-2026')).toBe('2026-10-01');
    expect(readDate('Oct 1, 2026')).toBe('2026-10-01');
    expect(readDate('October 1 2026')).toBe('2026-10-01');
  });

  it('rejects impossible or unreadable dates', () => {
    expect(readDate('02/30/2026')).toBeNull();
    expect(readDate('13/01/2026')).toBeNull();
    expect(readDate('yesterday')).toBeNull();
    expect(readDate(12)).toBeNull();
    expect(readDate(null)).toBeNull();
  });
});

describe('readTime', () => {
  it('reads Excel times and day fractions', () => {
    expect(readTime(excelTime(6, 0))).toBe('06:00');
    expect(readTime(excelTime(18, 30))).toBe('18:30');
    expect(readTime(0.25)).toBe('06:00');
    expect(readTime(0.75)).toBe('18:00');
    expect(readTime(46296.5)).toBe('12:00');
  });

  it('reads typed times', () => {
    expect(readTime('06:00')).toBe('06:00');
    expect(readTime('6:00')).toBe('06:00');
    expect(readTime('18:00:00')).toBe('18:00');
    expect(readTime('6:00 PM')).toBe('18:00');
    expect(readTime('12:00 am')).toBe('00:00');
    expect(readTime('12:30PM')).toBe('12:30');
    expect(readTime('6pm')).toBe('18:00');
    expect(readTime('0600')).toBe('06:00');
    expect(readTime('600')).toBe('06:00');
    expect(readTime(1830)).toBe('18:30');
  });

  it('rejects values that are not a time of day', () => {
    expect(readTime('24:00')).toBeNull();
    expect(readTime('6:75')).toBeNull();
    expect(readTime('13:00 pm')).toBeNull();
    expect(readTime('6')).toBeNull();
    expect(readTime(6)).toBeNull();
    expect(readTime('morning')).toBeNull();
  });
});

describe('readYesNo', () => {
  it('reads the rest day flag', () => {
    expect(readYesNo('Y')).toBe(true);
    expect(readYesNo('yes')).toBe(true);
    expect(readYesNo(true)).toBe(true);
    expect(readYesNo(null)).toBe(false);
    expect(readYesNo('N')).toBe(false);
    expect(readYesNo('maybe')).toBeNull();
  });
});

describe('shiftMinutes', () => {
  it('counts overnight shifts into the next day', () => {
    expect(shiftMinutes('06:00', '18:00')).toBe(720);
    expect(shiftMinutes('18:00', '06:00')).toBe(720);
    expect(shiftMinutes('06:00', '06:00')).toBe(1440);
  });
});

describe('parseRow', () => {
  const base = { employeeNo: 'EX-001', date: '2026-10-01', timeIn: '06:00', timeOut: '18:00' };

  it('parses a complete row', () => {
    const row = parseRow(5, { ...base, employeeName: 'DELA CRUZ, JUAN', scheduledIn: '06:00', scheduledOut: '18:00', restDay: 'y', remarks: 'Relief' });
    expect(row).toMatchObject({
      rowNumber: 5,
      employeeNo: 'EX-001',
      workDate: '2026-10-01',
      timeIn: '06:00',
      timeOut: '18:00',
      scheduledIn: '06:00',
      scheduledOut: '18:00',
      isRestDay: true,
      remarks: 'Relief',
      issues: [],
    });
    expect(row?.raw.restDay).toBe('Y');
  });

  it('skips rows without times (days not worked)', () => {
    expect(parseRow(5, { employeeNo: 'EX-001', date: '2026-10-01' })).toBeNull();
  });

  it('reports each problem on its column', () => {
    const row = parseRow(7, { date: 'someday', timeIn: '25:00', timeOut: '18:00', scheduledIn: '06:00', restDay: 'maybe' })!;
    expect(row.issues.map((i) => [i.field, i.severity])).toEqual([
      ['employeeNo', 'error'],
      ['date', 'error'],
      ['timeIn', 'error'],
      ['scheduledOut', 'error'],
      ['restDay', 'error'],
    ]);
    expect(row.issues[1]!.message).toBe('"someday" is not a date');
  });

  it('requires both times and rejects zero-length shifts', () => {
    expect(parseRow(2, { ...base, timeOut: null })!.issues[0]).toMatchObject({ field: 'timeOut', message: 'Time Out is required' });
    expect(parseRow(2, { ...base, timeOut: '06:00' })!.issues[0]!.message).toBe('Time In and Time Out are the same');
  });

  it('warns about shifts over 16 hours without blocking them', () => {
    expect(parseRow(2, { ...base, timeOut: '05:00' })!.issues).toEqual([
      { field: 'timeOut', message: 'Shift is longer than 16 hours', severity: 'warning' },
    ]);
  });
});

describe('readDtrWorkbook', () => {
  async function workbook(fill: (ws: ExcelJS.Worksheet) => void, sheetName = 'DTR'): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Instructions').getCell('A1').value = 'Read me';
    fill(wb.addWorksheet(sheetName));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  it('reads the DTR sheet by its headers, with Excel date and time cells', async () => {
    const data = await workbook((ws) => {
      ws.addRow(['Employee No', 'Employee Name', 'Date', 'Time In', 'Time Out', 'Rest Day']);
      ws.addRow(['EX-001', 'DELA CRUZ, JUAN', new Date(Date.UTC(2026, 9, 1)), excelTime(6, 0), excelTime(18, 0), '']);
      ws.addRow(['EX-001', 'DELA CRUZ, JUAN', new Date(Date.UTC(2026, 9, 2)), null, null, 'Y']);
      ws.addRow(['EX-002', 'SANTOS, ANA', '10/02/2026', '18:00', '06:00', '']);
      ws.getColumn(4).numFmt = 'hh:mm';
      ws.getColumn(5).numFmt = 'hh:mm';
    });
    const sheet = await readDtrWorkbook(data);
    expect(sheet.skipped).toBe(1);
    expect(sheet.rows.map((r) => [r.rowNumber, r.employeeNo, r.workDate, r.timeIn, r.timeOut, r.issues.length])).toEqual([
      [2, 'EX-001', '2026-10-01', '06:00', '18:00', 0],
      [4, 'EX-002', '2026-10-02', '18:00', '06:00', 0],
    ]);
  });

  it('names the missing template columns', async () => {
    const data = await workbook((ws) => ws.addRow(['Employee No', 'Date', 'Time In']), 'Sheet1');
    await expect(readDtrWorkbook(data)).rejects.toThrow('missing the column(s): Time Out');
  });

  it('rejects files that are not workbooks', async () => {
    await expect(readDtrWorkbook(Buffer.from('not a workbook'))).rejects.toBeInstanceOf(SheetError);
  });
});

describe('readHours', () => {
  it('reads numbers and durations', () => {
    expect(readHours(8)).toBe(8);
    expect(readHours('7.5')).toBe(7.5);
    expect(readHours('7:30')).toBe(7.5);
    expect(readHours(excelTime(4, 0))).toBe(4);
    expect(readHours(null)).toBe(0);
    expect(readHours(' ')).toBe(0);
  });

  it('reads day-off markers as not worked', () => {
    for (const marker of ['RD', 'off', 'A', 'AWOL', 'L', 'SL', 'VL', '-']) expect(readHours(marker)).toBe('off');
  });

  it('rejects anything else', () => {
    expect(readHours('8hrs')).toBeNull();
    expect(readHours(-2)).toBeNull();
    expect(readHours(true)).toBeNull();
  });
});

describe('readSchedule', () => {
  const shifts = { day: '07:00', night: '19:00' };

  it("reads the template's choices as the detachment's shift starts", () => {
    expect(readSchedule('Day', shifts)).toEqual({ start: '07:00', end: null, reliever: false });
    expect(readSchedule('Night', shifts)).toEqual({ start: '19:00', end: null, reliever: false });
    expect(readSchedule('Day - Reliever', shifts)).toEqual({ start: '07:00', end: null, reliever: true });
    expect(readSchedule('NIGHT SHIFT reliever', shifts)).toEqual({ start: '19:00', end: null, reliever: true });
    expect(readSchedule('Night')).toMatchObject({ start: '18:00' });
  });

  it('reads a time range', () => {
    expect(readSchedule('6AM-6PM')).toEqual({ start: '06:00', end: '18:00', reliever: false });
    expect(readSchedule('6:00 pm - 6:00 am')).toMatchObject({ start: '18:00', end: '06:00' });
    expect(readSchedule('7am to 7pm')).toMatchObject({ start: '07:00', end: '19:00' });
    expect(readSchedule('0600H-1800H')).toMatchObject({ start: '06:00', end: '18:00' });
    expect(readSchedule('22:00–06:00 (relief)')).toMatchObject({ start: '22:00', end: '06:00', reliever: false });
  });

  it("reads a shift's code, alone or as the template lists it", () => {
    const codes = new Map([['d1', { start: '06:00', end: '18:00' }]]);
    expect(readSchedule('D1', shifts, codes)).toEqual({ start: '06:00', end: '18:00', reliever: false });
    expect(readSchedule('d1 - Reliever', shifts, codes)).toEqual({ start: '06:00', end: '18:00', reliever: true });
    expect(readSchedule('D1 (6:00 AM - 6:00 PM) - Reliever', shifts, codes)).toEqual({ start: '06:00', end: '18:00', reliever: true });
    // A code since changed or removed: the times in parentheses still say the shift.
    expect(readSchedule('X9 (7:00 AM - 7:00 PM)', shifts, codes)).toEqual({ start: '07:00', end: '19:00', reliever: false });
    expect(readSchedule('X9', shifts, codes)).toBeNull();
  });

  it('rejects anything else', () => {
    expect(readSchedule('Reliever')).toBeNull();
    expect(readSchedule('Graveyard')).toBeNull();
    expect(readSchedule('6-6')).toBeNull();
    expect(readSchedule('6AM-6PM MON-SAT')).toBeNull();
    expect(readSchedule(null)).toBeNull();
  });
});

describe('readDayHeading', () => {
  const period = { startDate: '2026-09-01', endDate: '2026-09-15' };

  it('reads full dates and dates without a year', () => {
    expect(readDayHeading(new Date(Date.UTC(2026, 8, 1)))).toBe('2026-09-01');
    expect(readDayHeading('1-Sep', period)).toBe('2026-09-01');
    expect(readDayHeading('Sep 15', period)).toBe('2026-09-15');
    expect(readDayHeading('9/2', period)).toBe('2026-09-02');
  });

  it('takes the year nearest the cut-off', () => {
    expect(readDayHeading('31-Dec', { startDate: '2027-01-01', endDate: '2027-01-15' })).toBe('2026-12-31');
    expect(readDayHeading('1-Jan', { startDate: '2026-12-16', endDate: '2026-12-31' })).toBe('2027-01-01');
  });

  it('ignores weekday names and other headings', () => {
    expect(readDayHeading('TUE', period)).toBeNull();
    expect(readDayHeading('RG', period)).toBeNull();
  });
});

describe('parseSummaryDay', () => {
  const guard = { employeeNo: 'EX-001', employeeName: 'DELA CRUZ, JUAN', shiftSchedule: '6PM-6AM', date: '2026-09-01' };
  const parsed = (cells: Parameters<typeof parseSummaryDay>[1]) => {
    const row = parseSummaryDay(5, cells);
    if (!row || row === 'off') throw new Error(`expected a row, got ${row}`);
    return row;
  };

  it("adds the shift's unpaid break to a day with RG hours", () => {
    const breaks = new Map([['09:00-18:00', 60]]);
    const day = (regularHours: number, overtimeHours: number) =>
      parseSummaryDay(5, { ...guard, shiftSchedule: '9:00 AM - 6:00 PM', regularHours, overtimeHours }, undefined, breaks);
    expect(day(8, 0)).toMatchObject({ timeIn: '09:00', timeOut: '18:00', scheduledOut: '18:00', regularMinutes: 480 });
    expect(day(8, 2)).toMatchObject({ timeOut: '20:00' });
    // OT only: no break.
    expect(day(0, 2)).toMatchObject({ timeOut: '11:00' });
  });

  it('places the hours from the start of a Day or Night shift', () => {
    const row = parseSummaryDay(5, { ...guard, shiftSchedule: 'Night - Reliever', regularHours: 8, overtimeHours: 4 }, { day: '07:00', night: '19:00' });
    expect(row).toMatchObject({ timeIn: '19:00', timeOut: '07:00', scheduledIn: null, scheduledOut: null, regularMinutes: 480, isReliever: true, issues: [] });
    expect(row !== 'off' && row?.raw).toEqual({
      employeeNo: 'EX-001',
      employeeName: 'DELA CRUZ, JUAN',
      shiftSchedule: 'Night - Reliever',
      date: '2026-09-01',
      regularHours: '8',
      overtimeHours: '4',
      timeIn: '19:00',
      timeOut: '07:00',
    });
  });

  it('places the hours from the start of a time range and keeps the RG/OT split', () => {
    const row = parsed({ ...guard, regularHours: 8, overtimeHours: 4 });
    expect(row).toMatchObject({
      rowNumber: 5,
      employeeNo: 'EX-001',
      workDate: '2026-09-01',
      timeIn: '18:00',
      timeOut: '06:00',
      scheduledIn: '18:00',
      scheduledOut: '06:00',
      regularMinutes: 480,
      issues: [],
    });
    expect(row.raw).toMatchObject({ regularHours: '8', overtimeHours: '4', timeIn: '18:00', timeOut: '06:00' });
  });

  it('skips blank days and reports days marked as not worked', () => {
    expect(parseSummaryDay(5, { ...guard, regularHours: null, overtimeHours: 0 })).toBeNull();
    expect(parseSummaryDay(5, { ...guard, regularHours: 'RD', overtimeHours: null })).toBe('off');
  });

  it('stores a blank RG as 0 when there is OT, and warns', () => {
    const row = parsed({ ...guard, regularHours: null, overtimeHours: 4 });
    expect(row).toMatchObject({ regularMinutes: 0, timeIn: '18:00', timeOut: '22:00', raw: { regularHours: '0', overtimeHours: '4' } });
    expect(row.issues).toEqual([{ field: 'overtimeHours', message: 'OT with fewer than 8 RG hours', severity: 'warning' }]);
  });

  it('reports each problem on its cell', () => {
    const row = parsed({ employeeNo: null, employeeName: null, shiftSchedule: 'graveyard', date: null, regularHours: '8hrs', overtimeHours: 4 });
    expect(row.issues.map((i) => [i.field, i.severity])).toEqual([
      ['employeeNo', 'error'],
      ['date', 'error'],
      ['regularHours', 'error'],
      ['shiftSchedule', 'error'],
    ]);
    expect(row.timeIn).toBeNull();
  });

  it('requires a Shift Schedule and caps a day at 24 hours', () => {
    const noSchedule = parsed({ ...guard, shiftSchedule: null, regularHours: 8, overtimeHours: 0 });
    expect(noSchedule.issues[0]?.message).toBe('Shift Schedule is required (Day or Night)');
    const tooLong = parsed({ ...guard, regularHours: 8, overtimeHours: 17 });
    expect(tooLong.issues.map((i) => i.message)).toContain('RG and OT add up to more than 24 hours');
  });

  it('accepts a 24-hour duty with a warning', () => {
    const row = parsed({ ...guard, regularHours: 8, overtimeHours: 16 });
    expect(row).toMatchObject({ timeIn: '18:00', timeOut: '18:00' });
    expect(row.issues).toEqual([{ field: 'overtimeHours', message: 'Shift is longer than 16 hours', severity: 'warning' }]);
  });
});

describe('readDtrWorkbook with a DTR Summary', () => {
  /**
   * A sheet laid out like the client's "OIC and SIC DTR Breakdown" template v1.0: guard headings
   * merged over rows 2-5, weekdays in row 3, dates in row 4, RG/OT in row 5, guards from row 6.
   */
  async function summary(guards: unknown[][], options: { textDates?: boolean } = {}): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Version history').getCell('B17').value = 'v 1.0';
    const ws = wb.addWorksheet('Breakdown in Hours');
    ['No.', 'Employee ID', 'Name', 'Shift Schedule', 'Position'].forEach((h, i) => {
      ws.getCell(2, i + 1).value = h;
      ws.mergeCells(2, i + 1, 5, i + 1);
    });
    ws.getCell('F2').value = 'DTR SUMMARY for the month of: ____________';
    ws.mergeCells('F2:K2');
    [1, 2, 3].forEach((d, i) => {
      const c = 6 + i * 2;
      ws.getCell(3, c).value = ['TUE', 'WED', 'THU'][i];
      ws.mergeCells(3, c, 3, c + 1);
      ws.getCell(4, c).value = options.textDates ? `${d}-Sep` : new Date(Date.UTC(2026, 8, d));
      ws.mergeCells(4, c, 4, c + 1);
      ws.getCell(5, c).value = 'RG';
      ws.getCell(5, c + 1).value = 'OT';
    });
    ['RG HRS', 'OT HRS', 'TO HRS', 'DAYS', 'SIGNATURE'].forEach((h, i) => (ws.getCell(3, 13 + i).value = h));
    guards.forEach((g, i) => {
      const cells = [i + 1, ...g];
      cells.forEach((v, c) => (ws.getCell(6 + i, c + 1).value = v as ExcelJS.CellValue));
      ws.getCell(6 + i, 13).value = { formula: `SUM(F${6 + i}:K${6 + i})`, result: 0 };
    });
    const total = 6 + guards.length;
    ws.getCell(total, 1).value = 'Total # of Hours';
    ws.mergeCells(total, 1, total, 5);
    for (let c = 6; c <= 11; c++) ws.getCell(total, c).value = 99;
    ws.getCell(total + 4, 2).value = 'Prepared By:';
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  it("reads one shift per day with hours, under the right dates, from the detachment's shift starts", async () => {
    const data = await summary([
      ['EX-001', 'DELA CRUZ, JUAN', 'Day', 'Lobby 1', 8, 4, 8, 4, 'RD', null],
      ['EX-002', 'SANTOS, ANA', 'Night', 'Bldg. Roving', null, null, 8, null, 8, 4],
      ['EX-003', 'REYES, MARK', 'Night - Reliever', 'Reliever', 8, 4],
      [null, null, null, null, null, null, null, null, null, null],
    ]);
    const sheet = await readDtrWorkbook(data, { shifts: { day: '07:00', night: '19:00' } });
    expect(sheet.layout).toBe('summary');
    expect(sheet.skipped).toBe(1);
    expect(sheet.rows.map((r) => [r.rowNumber, r.employeeNo, r.workDate, r.timeIn, r.timeOut, r.isReliever, r.issues.length])).toEqual([
      [6, 'EX-001', '2026-09-01', '07:00', '19:00', false, 0],
      [6, 'EX-001', '2026-09-02', '07:00', '19:00', false, 0],
      [7, 'EX-002', '2026-09-02', '19:00', '03:00', false, 0],
      [7, 'EX-002', '2026-09-03', '19:00', '07:00', false, 0],
      [8, 'EX-003', '2026-09-01', '19:00', '07:00', true, 0],
    ]);
  });

  it('reads dates typed without a year using the cut-off', async () => {
    const data = await summary([['EX-001', 'DELA CRUZ, JUAN', 'Day', 'Lobby 1', 8, 4]], { textDates: true });
    const sheet = await readDtrWorkbook(data, { period: { startDate: '2026-09-01', endDate: '2026-09-15' } });
    expect(sheet.rows.map((r) => r.workDate)).toEqual(['2026-09-01']);
  });

  it('names a missing Shift Schedule column', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('DTR');
    ws.addRow(['Employee ID', 'Name', new Date(Date.UTC(2026, 8, 1))]);
    ws.addRow([null, null, 'RG', 'OT']);
    ws.addRow(['EX-001', 'DELA CRUZ, JUAN', 8, 4]);
    await expect(readDtrWorkbook(Buffer.from(await wb.xlsx.writeBuffer()))).rejects.toThrow('missing the column(s): Shift Schedule');
  });

  it('rejects a summary without hours', async () => {
    const data = await summary([['EX-001', 'DELA CRUZ, JUAN', 'Day', 'Lobby 1']]);
    await expect(readDtrWorkbook(data)).rejects.toThrow('has no RG or OT hours');
  });

  it('reads leave codes from Settings in the RG cells as leave, not shifts', async () => {
    const data = await summary([
      ['EX-001', 'DELA CRUZ, JUAN', 'Day', 'Lobby 1', 'VL', null, 'SL 4', 4, 8, null],
      ['EX-002', 'SANTOS, ANA', 'Day', 'Lobby 2', 'AWOL', null, 'el', null],
    ]);
    const sheet = await readDtrWorkbook(data, { leaveCodes: new Set(['VL', 'SL', 'EL']) });
    expect(sheet.rows.map((r) => [r.employeeNo, r.workDate])).toEqual([['EX-001', '2026-09-03']]);
    expect(sheet.leave).toEqual([
      { rowNumber: 6, employeeNo: 'EX-001', employeeName: 'DELA CRUZ, JUAN', date: '2026-09-01', code: 'VL', hours: null },
      { rowNumber: 6, employeeNo: 'EX-001', employeeName: 'DELA CRUZ, JUAN', date: '2026-09-02', code: 'SL', hours: 4 },
      { rowNumber: 7, employeeNo: 'EX-002', employeeName: 'SANTOS, ANA', date: '2026-09-02', code: 'EL', hours: null },
    ]);
    expect(sheet.skipped).toBe(1);
  });

  it('reads a summary with only leave', async () => {
    const data = await summary([['EX-001', 'DELA CRUZ, JUAN', 'Day', 'Lobby 1', 'VL', null]]);
    const sheet = await readDtrWorkbook(data, { leaveCodes: new Set(['VL']) });
    expect(sheet.rows).toEqual([]);
    expect(sheet.leave).toHaveLength(1);
  });
});

describe('readLeaveMark', () => {
  const codes = new Set(['VL', 'SL', 'SPL']);

  it('reads a leave code, with the hours written after it', () => {
    expect(readLeaveMark('VL', codes)).toEqual({ code: 'VL', hours: null });
    expect(readLeaveMark(' sl ', codes)).toEqual({ code: 'SL', hours: null });
    expect(readLeaveMark('SL 4', codes)).toEqual({ code: 'SL', hours: 4 });
    expect(readLeaveMark('VL4', codes)).toEqual({ code: 'VL', hours: 4 });
    expect(readLeaveMark('SPL-7.5h', codes)).toEqual({ code: 'SPL', hours: 7.5 });
    expect(readLeaveMark('VL (4 hrs)', codes)).toEqual({ code: 'VL', hours: 4 });
  });

  it('is not leave for other text, numbers or codes not in Settings', () => {
    expect(readLeaveMark('RD', codes)).toBeNull();
    expect(readLeaveMark('EL', codes)).toBeNull();
    expect(readLeaveMark(8, codes)).toBeNull();
    expect(readLeaveMark('VL', undefined)).toBeNull();
  });
});

describe('parseZenHoursRow', () => {
  const guard = { employeeNo: 'EX-001', employeeName: 'ALWAD, RONALD', position: 'GUARD' };

  it('keeps the hours per category, to the hundredth', () => {
    const row = parseZenHoursRow(9, { ...guard, hours: { RWD: 3.5, RWD_OT: 0.2166, RWN: '3', RWN_OT: '5:30', RHD: 0, RD: '-' } }, 15);
    expect(row).toMatchObject({ employeeNo: 'EX-001', workDate: null, timeIn: null, issues: [] });
    expect(row !== 'none' && row?.raw).toEqual({ ...guard, RWD: '3.5', RWD_OT: '0.22', RWN: '3', RWN_OT: '5.5' });
  });

  it('skips guards without hours and empty rows', () => {
    expect(parseZenHoursRow(9, { ...guard, hours: { RWD: 0 } })).toBe('none');
    expect(parseZenHoursRow(9, { employeeNo: null, employeeName: null, position: null, hours: {} })).toBeNull();
    expect(parseZenHoursRow(9, { employeeNo: null, employeeName: 'ADJUSTMENTS', position: null, hours: {} })).toBeNull();
  });

  it('flags unreadable hours, hours without a guard, and more hours than the cut-off holds', () => {
    const fields = (row: ReturnType<typeof parseZenHoursRow>) => (row && row !== 'none' ? row.issues.map((i) => [i.field, i.severity]) : row);
    expect(fields(parseZenHoursRow(9, { ...guard, hours: { RWD: '8 hrs' } }))).toEqual([['RWD', 'error']]);
    expect(fields(parseZenHoursRow(9, { employeeNo: null, employeeName: 'Adjustments', position: null, hours: { RWD: 4 } }))).toEqual([['employeeName', 'error']]);
    expect(fields(parseZenHoursRow(9, { employeeNo: null, employeeName: null, position: null, hours: { RWD: 4 } }))).toEqual([['employeeNo', 'error']]);
    expect(fields(parseZenHoursRow(9, { ...guard, hours: { RWD: 200, RWD_OT: 50 } }, 15))).toEqual([[null, 'warning']]);
    expect(fields(parseZenHoursRow(9, { ...guard, hours: { RWD: 300, RWD_OT: 100 } }, 15))).toEqual([[null, 'error']]);
  });
});
