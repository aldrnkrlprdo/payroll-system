import { describe, expect, it } from 'vitest';
import { absoluteSpan, entryHours, findOverlaps, shiftFromStaging, shiftOf, totalsByDayType, validateZenHours, type ShiftRef } from './dtr.validation.js';
import { parseZenHoursRow, type ParsedRow } from './dtr.sheet.js';

const fileRow = (rowNumber: number, employeeId: number, date: string, timeIn: string, timeOut: string): ShiftRef => ({
  employeeId,
  rowNumber,
  ...absoluteSpan(date, timeIn, timeOut),
});

describe('absoluteSpan', () => {
  it('puts an overnight shift into the next day', () => {
    const night = absoluteSpan('2026-10-01', '18:00', '06:00');
    const nextMorning = absoluteSpan('2026-10-02', '06:00', '18:00');
    expect(night.end).toBe(nextMorning.start);
  });
});

describe('findOverlaps', () => {
  it('accepts back-to-back shifts, including across midnight', () => {
    const shifts = [
      fileRow(2, 1, '2026-10-01', '06:00', '18:00'),
      fileRow(3, 1, '2026-10-01', '18:00', '06:00'),
      fileRow(4, 1, '2026-10-02', '06:00', '18:00'),
    ];
    expect(findOverlaps(shifts).size).toBe(0);
  });

  it('flags the later of two overlapping rows', () => {
    const shifts = [fileRow(2, 1, '2026-10-01', '06:00', '18:00'), fileRow(5, 1, '2026-10-01', '17:00', '23:00')];
    const found = findOverlaps(shifts);
    expect([...found.keys()]).toEqual([5]);
    expect(found.get(5)?.rowNumber).toBe(2);
  });

  it('flags exact duplicates', () => {
    const shifts = [fileRow(2, 1, '2026-10-01', '06:00', '18:00'), fileRow(3, 1, '2026-10-01', '06:00', '18:00')];
    expect([...findOverlaps(shifts).keys()]).toEqual([3]);
  });

  it('flags a night shift running into the next day shift', () => {
    const shifts = [fileRow(2, 1, '2026-10-01', '18:00', '07:00'), fileRow(3, 1, '2026-10-02', '06:00', '18:00')];
    expect([...findOverlaps(shifts).keys()]).toEqual([3]);
  });

  it('compares each employee only with themself', () => {
    const shifts = [fileRow(2, 1, '2026-10-01', '06:00', '18:00'), fileRow(3, 2, '2026-10-01', '06:00', '18:00')];
    expect(findOverlaps(shifts).size).toBe(0);
  });

  it('flags rows that collide with shifts already in the DTR', () => {
    const existing: ShiftRef = {
      employeeId: 1,
      ...absoluteSpan('2026-10-01', '06:00', '18:00'),
      existing: { importId: 9, workDate: '2026-10-01', timeIn: '06:00', timeOut: '18:00' },
    };
    const found = findOverlaps([fileRow(4, 1, '2026-10-01', '07:00', '19:00'), existing]);
    expect(found.get(4)?.existing?.importId).toBe(9);
  });
});

describe('entryHours', () => {
  const shift = { workDate: '2026-10-01', timeIn: '06:00', timeOut: '18:00', scheduledIn: null, scheduledOut: null, isRestDay: false, regularMinutes: null };
  const hoursOf = (r: ReturnType<typeof entryHours>) => Object.fromEntries(Object.entries(r.hours).map(([k, v]) => [k, v.toFixed(2)]));

  it('splits a 12-hour day shift into 8 regular and 4 overtime hours', () => {
    const r = entryHours(shift, new Map());
    expect(r.dayType).toBe('REGULAR');
    expect(hoursOf(r)).toEqual({ RWD: '8.00', RWD_OT: '4.00' });
  });

  it("keeps a DTR Summary's RG/OT split and finds the night hours of a night shift", () => {
    // RG 6, OT 4 on a 6PM-6AM schedule: 18:00 to 04:00, night from 22:00.
    const r = entryHours({ ...shift, timeIn: '18:00', timeOut: '04:00', scheduledIn: '18:00', scheduledOut: '06:00', regularMinutes: 360 }, new Map());
    expect(hoursOf(r)).toEqual({ RWD: '4.00', RWN: '2.00', RWN_OT: '4.00' });
    expect(r.undertimeMinutes).toBe(120);
  });

  it('applies the holiday calendar, with a rest day as a regular day', () => {
    expect(entryHours(shift, new Map([['2026-10-01', 'REGULAR']])).dayType).toBe('REGULAR_HOLIDAY');
    expect(entryHours({ ...shift, isRestDay: true }, new Map([['2026-10-01', 'SPECIAL']])).dayType).toBe('SPECIAL_HOLIDAY');
    expect(entryHours({ ...shift, isRestDay: true }, new Map()).dayType).toBe('REGULAR');
  });

  it('measures lateness and undertime against the schedule', () => {
    const r = entryHours({ ...shift, timeIn: '06:20', timeOut: '17:30', scheduledIn: '06:00', scheduledOut: '18:00' }, new Map());
    expect([r.lateMinutes, r.undertimeMinutes]).toEqual([20, 30]);
  });
});

describe('shiftFromStaging', () => {
  const staged = { workDate: new Date('2026-10-01T00:00:00Z'), timeIn: '06:00', timeOut: '16:00' };

  it("reads a DTR Summary row's RG hours as the regular minutes", () => {
    const raw = { regularHours: '7.5', overtimeHours: '2.5', scheduledIn: '06:00', scheduledOut: '18:00' };
    expect(shiftFromStaging({ ...staged, raw }, new Map())).toMatchObject({ regularMinutes: 450, scheduledIn: '06:00', isRestDay: false, breakMinutes: 0 });
  });

  it('leaves shift list rows to the 8-hour rule', () => {
    expect(shiftFromStaging({ ...staged, raw: { restDay: 'Y' } }, new Map())).toMatchObject({ regularMinutes: null, isRestDay: true });
  });

  it("takes the break of the shift it's scheduled on", () => {
    const breaks = new Map([['09:00-18:00', 60]]);
    const office = { ...staged, timeIn: '09:00', timeOut: '18:00' };
    const row = shiftFromStaging({ ...office, raw: { scheduledIn: '09:00', scheduledOut: '18:00' } }, breaks);
    expect(row.breakMinutes).toBe(60);
    const calc = entryHours(row, new Map());
    expect(calc.undertimeMinutes).toBe(0);
    expect(Object.fromEntries(Object.entries(calc.hours).map(([k, v]) => [k, v.toFixed(2)]))).toEqual({ RWD: '8.00' });
    expect(shiftFromStaging({ ...office, raw: { scheduledIn: '06:00', scheduledOut: '18:00' } }, breaks).breakMinutes).toBe(0);
  });
});

describe('shiftOf', () => {
  const post = { dayShiftStart: '06:00', nightShiftStart: '18:00' };

  it('tells the Day shift from the Night shift by the start time', () => {
    expect(shiftOf('06:00', post)).toBe('DAY');
    expect(shiftOf('12:00', post)).toBe('DAY');
    expect(shiftOf('18:00', post)).toBe('NIGHT');
    expect(shiftOf('02:00', post)).toBe('NIGHT');
    expect(shiftOf('05:59', post)).toBe('NIGHT');
  });

  it('follows the detachment shift times', () => {
    expect(shiftOf('19:00', { dayShiftStart: '07:00', nightShiftStart: '19:00' })).toBe('NIGHT');
    expect(shiftOf('06:30', { dayShiftStart: '07:00', nightShiftStart: '19:00' })).toBe('NIGHT');
  });
});

describe('totalsByDayType', () => {
  it('splits a guard’s cut-off hours into one entry per day type, with rest-day hours as work-day hours', () => {
    const groups = totalsByDayType({ employeeNo: 'EX-001', RWD: '67.66', RWD_OT: '20.24', RHN: '8', RD: '12', SHRD_OT: '2' });
    expect(groups.map((g) => [g.dayType, Object.fromEntries(Object.entries(g.hours).map(([c, h]) => [c, h.toFixed(2)]))])).toEqual([
      ['REGULAR', { RWD: '79.66', RWD_OT: '20.24' }],
      ['REGULAR_HOLIDAY', { RHN: '8.00' }],
      ['SPECIAL_HOLIDAY', { SHD_OT: '2.00' }],
    ]);
  });
});

describe('validateZenHours', () => {
  const ctx = { period: { startDate: '2026-10-01', endDate: '2026-10-15' }, detachment: { id: 5, name: 'RE GREEN GATE', clientId: 1 } };
  const emp = (id: number, employeeNo: string, lastName: string, firstName: string, assigned = true, middleName: string | null = null) => ({
    id,
    employeeNo,
    lastName,
    firstName,
    middleName,
    status: 'ACTIVE',
    statusEffectiveDate: null,
    assignments: assigned ? [{ id }] : [],
  });
  const people = [
    emp(1, 'TEST-A429-01', 'ALWAD', 'RONALD', true, 'MENDOZA'),
    emp(2, 'TEST-A429-02', 'PASCUA', 'JOEL'),
    emp(3, 'EX-0100', 'SANTOS', 'ANA', false),
    emp(4, 'EX-0101', 'SANTOS', 'ANA', true),
    emp(5, 'EX-0102', 'REYES', 'MARIA', false),
    emp(6, 'EX-0103', 'REYES', 'MARIA', false),
  ];
  const db = (aliases: Array<{ kind: 'NAME' | 'ID'; alias: string; employeeId: number }> = []) =>
    ({
      employee: { findMany: async () => people },
      employeeAlias: { findMany: async () => aliases },
      dtrEntry: { findMany: async () => [] },
      systemSetting: { findMany: async () => [] },
      position: { findMany: async () => [] },
    }) as unknown as Parameters<typeof validateZenHours>[0];
  const row = (n: number, employeeNo: string | null, employeeName: string | null) =>
    parseZenHoursRow(n, { employeeNo, employeeName, position: 'GUARD', hours: { RWD: 8 } }) as ParsedRow;
  const check = async (rows: ParsedRow[], aliases?: Parameters<typeof db>[0]) =>
    (await validateZenHours(db(aliases), ctx, rows)).map((r) => [r.employeeId, r.issues.map((i) => `${i.severity}: ${i.message}`)]);

  it('finds guards by name in any format, and by an ID written another way', async () => {
    expect(await check([row(5, null, 'ALWAD R'), row(6, null, 'Joel Pascua'), row(7, 'test a429 01', 'ALWAD, RONALD M.')])).toEqual([
      [1, []],
      [2, []],
      [1, ['error: Same guard as row 5. Put their hours on one row.']],
    ]);
  });

  it('takes an ID with another prefix but the same number, with a warning', async () => {
    expect(await check([row(5, 'ZH-00100', 'SANTOS, ANA')])).toEqual([
      [3, ['warning: Employee ID "ZH-00100" taken as EX-0100, which has the same number', expect.stringContaining('Not assigned')]],
    ]);
  });

  it("refuses an ID and a name that are different people, and looks up the name when the ID isn't known", async () => {
    expect(await check([row(5, 'TEST-A429-02', 'ALWAD, RONALD'), row(6, 'ZEN-77', 'PASCUA JOEL')])).toEqual([
      [null, ['error: The name doesn\'t match Employee ID "TEST-A429-02", which is PASCUA, JOEL (TEST-A429-02). Pick the right employee, or correct the name or ID.']],
      [2, ['warning: Employee ID "ZEN-77" isn\'t in the masterfile; looked for the name instead']],
    ]);
  });

  it('prefers the guard assigned to the detachment, and leaves a true tie to the uploader', async () => {
    const [santos, reyes] = await check([row(5, null, 'SANTOS, ANA'), row(6, null, 'REYES, MARIA')]);
    expect(santos).toEqual([4, []]);
    expect(reyes![0]).toBeNull();
    expect(reyes![1]).toEqual([expect.stringContaining('"REYES, MARIA" could be 2 employees')]);
  });

  it('uses names and IDs matched by hand before', async () => {
    const learned = [
      { kind: 'NAME' as const, alias: 'BOY ALWAD', employeeId: 1 },
      { kind: 'ID' as const, alias: 'ZEN77', employeeId: 2 },
    ];
    expect(await check([row(5, null, 'Boy Alwad'), row(6, 'zen-77', 'PASCUA J'), row(7, null, 'REYES, MARIA')], learned)).toEqual([
      [1, []],
      [2, []],
      [null, [expect.stringContaining('could be 2 employees')]],
    ]);
  });
});
