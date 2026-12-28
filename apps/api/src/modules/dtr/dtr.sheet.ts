import { BILLING_SUMMARY_HEADINGS, DTR_FIELD_LABELS, HOUR_CATEGORY_INFO, HourCategory, type DtrField, type DtrIssue, type DtrRawRow } from '@payroll/shared';
import ExcelJS from 'exceljs';

// Reads an uploaded DTR workbook into rows. Pure: no database access. Checks here are the ones a
// single row can fail on its own; service.ts adds the masterfile, cut-off and overlap checks.
//
// Three layouts are read:
// - the DTR Summary the client's OICs and SICs fill in ("Breakdown in Hours"): one row per guard
//   with a Shift Schedule of Day or Night, then RG and OT hours under each date. Each day with
//   hours becomes one row here: a shift that starts when the detachment's Day or Night shift
//   starts and lasts RG + OT hours, so night hours can be found.
// - the shift list: one row per shift with Employee No, Date, Time In and Time Out.
// - Zen Hours: one row per guard with the hours per category (RWD, RWN-OT...) for the whole
//   cut-off, in the columns of the client's billing summary, whose TOTAL RENDERED HOURS can be
//   uploaded as it is. Each guard with hours becomes one row here, with no date or times.

export const MAX_ROWS = 5000;
const DAY_MS = 86_400_000;
/** Excel's day 0 for serial dates (the 1900 leap-year bug is already folded in). */
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
const LONG_SHIFT_MINUTES = 16 * 60;
const REGULAR_MINUTES = 8 * 60;

export interface ParsedRow {
  rowNumber: number;
  raw: DtrRawRow;
  employeeNo: string | null;
  workDate: string | null;
  timeIn: string | null;
  timeOut: string | null;
  scheduledIn: string | null;
  scheduledOut: string | null;
  isRestDay: boolean;
  /** Minutes paid at the regular rate before overtime, as a DTR Summary's RG records them; null applies the 8-hour rule. */
  regularMinutes: number | null;
  /** Marked as a reliever (Shift Schedule "Day - Reliever"), so not expected to be assigned to the detachment. */
  isReliever: boolean;
  remarks: string | null;
  issues: DtrIssue[];
}

export type DtrLayout = 'summary' | 'list' | 'zenHours';

/** A day of leave in a DTR Summary: a leave code from Settings in the day's RG cell, e.g. "VL" or "SL 4". */
export interface ParsedLeave {
  rowNumber: number;
  employeeNo: string | null;
  employeeName: string | null;
  date: string | null;
  code: string;
  /** Hours written after the code; null for a whole day. */
  hours: number | null;
}

export interface ParsedSheet {
  layout: DtrLayout;
  rows: ParsedRow[];
  /**
   * Days not worked that had something in them: list rows without times, summary days marked RD,
   * A, L and the like. For Zen Hours, guards listed without hours.
   */
  skipped: number;
  /** Leave marked in a DTR Summary's day cells; other layouts have none. */
  leave?: ParsedLeave[];
}

/** The cut-off being uploaded for. Dates typed without a year ("1-Sep") take the year nearest to it. */
export interface PeriodHint {
  startDate: string;
  endDate: string;
}

/** When a detachment's Day and Night shifts start, "HH:mm". */
export interface ShiftStarts {
  day: string;
  night: string;
}
export const DEFAULT_SHIFTS: ShiftStarts = { day: '06:00', night: '18:00' };

export interface ReadOptions {
  period?: PeriodHint;
  shifts?: ShiftStarts;
  /** Unpaid breaks of the shifts in Settings, keyed "HH:mm-HH:mm" (shiftBreaks). */
  breaks?: ReadonlyMap<string, number>;
  /** Codes of the shifts in Settings, keyed in lowercase (shiftCodes). */
  codes?: ReadonlyMap<string, ShiftTimes>;
  /** The leave codes in Settings, in capitals: one in a DTR Summary's RG cell files leave. */
  leaveCodes?: ReadonlySet<string>;
}

/** A shift's start and end, "HH:mm". */
export interface ShiftTimes {
  start: string;
  end: string;
}

/** Header text (lowercase letters and digits only) → template column. */
const HEADER_ALIASES: Record<string, DtrField> = {
  employeeno: 'employeeNo',
  employeenumber: 'employeeNo',
  empno: 'employeeNo',
  idno: 'employeeNo',
  employeename: 'employeeName',
  name: 'employeeName',
  date: 'date',
  workdate: 'date',
  timein: 'timeIn',
  in: 'timeIn',
  timeout: 'timeOut',
  out: 'timeOut',
  scheduledin: 'scheduledIn',
  schedin: 'scheduledIn',
  scheduledout: 'scheduledOut',
  schedout: 'scheduledOut',
  restday: 'restDay',
  rd: 'restDay',
  remarks: 'remarks',
};
const REQUIRED: DtrField[] = ['employeeNo', 'date', 'timeIn', 'timeOut'];

type Plain = string | number | boolean | Date | null;

/** Unwraps formulas, rich text and hyperlinks to the value the cell shows. */
export function plainValue(v: ExcelJS.CellValue | undefined): Plain {
  if (v === null || v === undefined) return null;
  if (v instanceof Date || typeof v !== 'object') return v;
  if ('richText' in v) return v.richText.map((t) => t.text).join('');
  if ('formula' in v || 'sharedFormula' in v) return plainValue((v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
  if ('text' in v) return String(v.text);
  return null; // error values such as #N/A
}

function text(v: Plain): string {
  if (v === null) return '';
  if (v instanceof Date) return v.toISOString();
  return String(v).trim();
}

const pad = (n: number) => String(n).padStart(2, '0');
const isoFromUtc = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

function validIso(y: number, m: number, d: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? isoFromUtc(date) : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * A date cell → "YYYY-MM-DD". Accepts Excel dates, serial numbers, and text as 2026-10-01,
 * 10/01/2026 (month first, as Excel shows dates in the Philippines), 01-Oct-2026, or Oct 1, 2026.
 */
export function readDate(v: Plain): string | null {
  if (v instanceof Date) return isoFromUtc(v);
  if (typeof v === 'number') {
    return v > 20_000 && v < 80_000 ? isoFromUtc(new Date(EXCEL_EPOCH_MS + Math.floor(v) * DAY_MS)) : null;
  }
  const s = text(v).toLowerCase();
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (m) return validIso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return validIso(Number(m[3]), Number(m[1]), Number(m[2]));
  m = /^(\d{1,2})[-\s]([a-z]{3})[a-z]*[-\s,]+(\d{4})$/.exec(s);
  if (m && MONTHS.includes(m[2]!)) return validIso(Number(m[3]), MONTHS.indexOf(m[2]!) + 1, Number(m[1]));
  m = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m && MONTHS.includes(m[1]!)) return validIso(Number(m[3]), MONTHS.indexOf(m[1]!) + 1, Number(m[2]));
  return null;
}

const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/**
 * A time cell → "HH:mm". Accepts Excel times, day fractions, and text as 06:00, 6:00 PM, 6PM,
 * or 0600. A bare number like 600 is read as HHmm.
 */
export function readTime(v: Plain): string | null {
  if (v instanceof Date) return clock((((Math.round(v.getTime() / 60_000)) % 1440) + 1440) % 1440);
  if (typeof v === 'number') {
    if (Number.isInteger(v) && v >= 100 && v <= 2359 && v % 100 < 60) return clock(Math.floor(v / 100) * 60 + (v % 100));
    if (!Number.isInteger(v) && v > 0) return clock(Math.round((v % 1) * 1440) % 1440);
    return null;
  }
  const s = text(v).toLowerCase().replace(/\s+/g, '');
  const m =
    /^(\d{1,2})[:.](\d{2})(?::\d{2})?(am|pm|a|p)?$/.exec(s) ?? // 06:00, 6:00 pm, 18.30
    /^(\d{1,2})()(am|pm|a|p)$/.exec(s) ?? // 6pm
    /^(\d{1,2})(\d{2})()$/.exec(s); // 0600, 600
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const meridiem = m[3]?.[0];
  if (min > 59) return null;
  if (meridiem) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (meridiem === 'p' ? 12 : 0);
  }
  return h <= 23 ? clock(h * 60 + min) : null;
}

/** "Y"/"Yes"/"1"/TRUE → true, blank/"N"/"No"/"0"/FALSE → false, anything else → null. */
export function readYesNo(v: Plain): boolean | null {
  if (typeof v === 'boolean') return v;
  const s = text(v).toLowerCase();
  if (['y', 'yes', '1', 'true', '✓', 'x'].includes(s)) return true;
  if (['', 'n', 'no', '0', 'false'].includes(s)) return false;
  return null;
}

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
/** Length of a shift in minutes; an end at or before the start is the next day. */
export const shiftMinutes = (start: string, end: string) => (minutesOf(end) - minutesOf(start) + 1440) % 1440 || 1440;

/** Parses one row's cells (already unwrapped) into a DTR row with its single-row issues. */
export function parseRow(rowNumber: number, cells: Partial<Record<DtrField, Plain>>): ParsedRow | null {
  const issues: DtrIssue[] = [];
  const error = (field: DtrField | null, message: string) => issues.push({ field, message, severity: 'error' });
  const raw: DtrRawRow = {};
  for (const [field, value] of Object.entries(cells) as Array<[DtrField, Plain]>) {
    const t = text(value);
    if (t) raw[field] = t;
  }

  const timeInText = text(cells.timeIn ?? null);
  const timeOutText = text(cells.timeOut ?? null);
  if (!timeInText && !timeOutText) return null; // a day not worked, or an empty row

  const employeeNo = text(cells.employeeNo ?? null) || null;
  if (!employeeNo) error('employeeNo', 'Employee No is required');

  const workDate = readDate(cells.date ?? null);
  if (workDate) raw.date = workDate;
  else error('date', raw.date ? `"${raw.date}" is not a date` : 'Date is required');

  const readClock = (field: DtrField, required: boolean): string | null => {
    const value = cells[field] ?? null;
    if (!text(value)) {
      if (required) error(field, `${DTR_FIELD_LABELS[field]} is required`);
      return null;
    }
    const t = readTime(value);
    if (t) raw[field] = t;
    else error(field, `"${raw[field]}" is not a time (use HH:mm, e.g. 06:00 or 18:00)`);
    return t;
  };
  const timeIn = readClock('timeIn', true);
  const timeOut = readClock('timeOut', true);
  if (timeIn && timeOut) {
    if (timeIn === timeOut) error('timeOut', 'Time In and Time Out are the same');
    else if (shiftMinutes(timeIn, timeOut) > LONG_SHIFT_MINUTES) {
      issues.push({ field: 'timeOut', message: 'Shift is longer than 16 hours', severity: 'warning' });
    }
  }

  const scheduledIn = readClock('scheduledIn', false);
  const scheduledOut = readClock('scheduledOut', false);
  if (Boolean(raw.scheduledIn) !== Boolean(raw.scheduledOut)) {
    error(raw.scheduledIn ? 'scheduledOut' : 'scheduledIn', 'Enter both Scheduled In and Scheduled Out, or neither');
  } else if (scheduledIn && scheduledIn === scheduledOut) {
    error('scheduledOut', 'Scheduled In and Scheduled Out are the same');
  }

  const restDay = readYesNo(cells.restDay ?? null);
  if (restDay === null) error('restDay', `Rest Day must be Y or blank, not "${raw.restDay}"`);
  if (restDay !== null) raw.restDay = restDay ? 'Y' : '';
  if (!raw.restDay) delete raw.restDay;

  return {
    rowNumber,
    raw,
    employeeNo,
    workDate,
    timeIn,
    timeOut,
    scheduledIn,
    scheduledOut,
    isRestDay: restDay === true,
    regularMinutes: null,
    isReliever: false,
    remarks: raw.remarks ?? null,
    issues,
  };
}

/** Cell text that marks a day as not worked: rest day, off, absent, AWOL, leave. */
const NOT_WORKED = new Set(['rd', 'off', 'a', 'ab', 'abs', 'absent', 'awol', 'l', 'lv', 'leave', 'sl', 'vl', 'el', 'sil', 'ml', 'pl', 'na', 'n/a', '-', '--', '–', '—']);

/**
 * An RG or OT cell → hours: 0 when blank, "off" when marked as not worked (RD, A, L...), null when
 * unreadable. Accepts numbers such as 8 or 7.5, and durations such as 7:30.
 */
export function readHours(v: Plain): number | 'off' | null {
  if (v === null) return 0;
  if (typeof v === 'number') return v >= 0 ? v : null;
  if (v instanceof Date) {
    const minutes = Math.round((v.getTime() - EXCEL_EPOCH_MS) / 60_000);
    return minutes >= 0 && minutes <= 1440 ? minutes / 60 : null;
  }
  const s = text(v).toLowerCase();
  if (!s) return 0;
  if (NOT_WORKED.has(s)) return 'off';
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(s);
  return m ? Number(m[1]) + Number(m[2]) / 60 : null;
}

/**
 * A leave code from Settings in a DTR Summary's RG cell, with the hours of leave when written after
 * it: "VL" → a whole day, "SL 4", "SL4" or "SL-4h" → 4 hours. Null when the cell isn't leave.
 */
export function readLeaveMark(v: Plain, codes?: ReadonlySet<string>): { code: string; hours: number | null } | null {
  if (!codes?.size || typeof v !== 'string') return null;
  const s = v.trim().toUpperCase();
  if (codes.has(s)) return { code: s, hours: null };
  const m = /^([A-Z][A-Z-]*?)\s*[-:=(]?\s*(\d{1,2}(?:\.\d{1,2})?)\s*(?:H|HR|HRS|HOURS?)?\)?$/.exec(s);
  return m && codes.has(m[1]!) ? { code: m[1]!, hours: Number(m[2]) } : null;
}

/** Minutes → hours as a short decimal: 450 → "7.5", 480 → "8". */
export const hoursText = (minutes: number) => String(Number((minutes / 60).toFixed(2)));

export interface Schedule {
  start: string;
  /** Known only when the schedule is written as a time range. */
  end: string | null;
  reliever: boolean;
}

const RELIEVER = /[\s\-–—/]*\b(?:reliever|relieving|relief)\b/g;

/**
 * A Shift Schedule → when the shift starts. The template offers the shifts in Settings as time
 * ranges ("6:00 AM - 6:00 PM", "6:00 AM - 6:00 PM - Reliever"), with the shift's code first when it
 * has one ("D1 (6:00 AM - 6:00 PM)"), or Day, Night, Day - Reliever and Night - Reliever when none
 * are listed; Day and Night start at the detachment's shift times. A code alone ("D1", "D1 -
 * Reliever") is read as its shift. Other ranges such as 6AM-6PM, 06:00-18:00 or 0600H-1800H are read
 * too. A note in parentheses is ignored, unless what is outside them can't be read: then the
 * parentheses are read as the shift, so a template choice still reads after its code is changed.
 */
export function readSchedule(v: Plain, shifts: ShiftStarts = DEFAULT_SHIFTS, codes: ReadonlyMap<string, ShiftTimes> = new Map()): Schedule | null {
  const full = text(v).toLowerCase();
  const s = full.replace(/\(.*?\)/g, ' ').trim();
  const reliever = s.search(RELIEVER) >= 0;
  const rest = s.replace(RELIEVER, '').trim();
  const coded = codes.get(rest);
  if (coded) return { ...coded, reliever };
  const named = /^(day|night)(?:\s*shift)?$/.exec(rest);
  if (named) return { start: shifts[named[1] as keyof ShiftStarts], end: null, reliever };
  const range = (t: string): ShiftTimes | null => {
    const parts = t.split(/\s*(?:-|–|—|\/|\bto\b)\s*/).filter(Boolean);
    if (parts.length !== 2) return null;
    const [start, end] = parts.map((p) => readTime(p.replace(/\s*(?:hrs?|h)$/, '')));
    return start && end ? { start, end } : null;
  };
  const inner = /\((.*?)\)/.exec(full)?.[1]?.trim();
  const times = range(rest) ?? (inner ? range(inner) : null);
  return times ? { ...times, reliever } : null;
}

/**
 * A date heading of a DTR Summary → "YYYY-MM-DD". Besides full dates, accepts dates without a year
 * (1-Sep, Sep 1, 9/1), which take the year that puts them nearest the cut-off.
 */
export function readDayHeading(v: Plain, period?: PeriodHint): string | null {
  const full = readDate(v);
  if (full) return full;
  const s = text(v).toLowerCase();
  let month = 0;
  let day = 0;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,2})[-\s]([a-z]{3})[a-z]*\.?$/.exec(s)) && MONTHS.includes(m[2]!)) {
    [day, month] = [Number(m[1]), MONTHS.indexOf(m[2]!) + 1];
  } else if ((m = /^([a-z]{3})[a-z]*\.?[-\s](\d{1,2})$/.exec(s)) && MONTHS.includes(m[1]!)) {
    [month, day] = [MONTHS.indexOf(m[1]!) + 1, Number(m[2])];
  } else if ((m = /^(\d{1,2})\/(\d{1,2})$/.exec(s))) {
    [month, day] = [Number(m[1]), Number(m[2])];
  } else {
    return null;
  }
  const anchor = period ? Date.parse(`${period.startDate}T00:00:00Z`) : Date.now();
  const year = new Date(anchor).getUTCFullYear();
  const candidates = [year - 1, year, year + 1].map((y) => validIso(y, month, day)).filter((d): d is string => d !== null);
  const distance = (iso: string) => Math.abs(Date.parse(`${iso}T00:00:00Z`) - anchor);
  return candidates.sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

const clockAfter = (start: string, minutes: number) => clock((minutesOf(start) + minutes) % 1440);

export interface SummaryDayCells {
  employeeNo: Plain;
  employeeName: Plain;
  shiftSchedule: Plain;
  /** The date heading of the day's RG/OT columns, read; null when it couldn't be. */
  date: string | null;
  regularHours: Plain;
  overtimeHours: Plain;
}

/**
 * One day of a guard's row in a DTR Summary → a shift starting when the Shift Schedule starts and
 * lasting RG + OT hours, with the RG/OT split kept as recorded. A shift with an unpaid break in
 * Settings lasts the break longer: 8 RG on 9:00 AM - 6:00 PM with a 60-minute break ends at 18:00.
 * Returns null for a blank day and "off" for a day marked as not worked.
 */
export function parseSummaryDay(
  rowNumber: number,
  cells: SummaryDayCells,
  shifts: ShiftStarts = DEFAULT_SHIFTS,
  breaks: ReadonlyMap<string, number> = new Map(),
  codes: ReadonlyMap<string, ShiftTimes> = new Map(),
): ParsedRow | 'off' | null {
  const rg = readHours(cells.regularHours);
  const ot = readHours(cells.overtimeHours);
  const none = (h: typeof rg) => h === 0 || h === 'off';
  if (none(rg) && none(ot)) return rg === 'off' || ot === 'off' ? 'off' : null;

  const issues: DtrIssue[] = [];
  const add = (severity: DtrIssue['severity']) => (field: DtrField | null, message: string) => issues.push({ field, message, severity });
  const error = add('error');
  const warning = add('warning');
  const raw: DtrRawRow = {};
  for (const field of ['employeeNo', 'employeeName', 'shiftSchedule', 'regularHours', 'overtimeHours'] as const) {
    const t = text(cells[field]);
    if (t) raw[field] = t;
  }
  if (cells.date) raw.date = cells.date;

  const employeeNo = raw.employeeNo ?? null;
  if (!employeeNo) error('employeeNo', 'Employee ID is required');
  if (!cells.date) error('date', 'The date above these RG/OT columns could not be read');

  const minutes = (field: 'regularHours' | 'overtimeHours', hours: number | 'off' | null): number | null => {
    if (hours === null) {
      error(field, `"${raw[field]}" is not a number of hours`);
      return null;
    }
    const m = hours === 'off' ? 0 : Math.round(hours * 60);
    raw[field] = hoursText(m);
    return m;
  };
  const regular = minutes('regularHours', rg);
  const overtime = minutes('overtimeHours', ot);
  const total = regular !== null && overtime !== null ? regular + overtime : null;
  if (total !== null && regular !== null && overtime !== null) {
    if (total > 1440) error('overtimeHours', 'RG and OT add up to more than 24 hours');
    else if (total > LONG_SHIFT_MINUTES) warning('overtimeHours', 'Shift is longer than 16 hours');
    if (regular > REGULAR_MINUTES) warning('regularHours', 'More than 8 RG hours (hours past 8 are normally OT)');
    else if (regular < REGULAR_MINUTES && overtime > 0) warning('overtimeHours', 'OT with fewer than 8 RG hours');
  }

  const schedule = readSchedule(cells.shiftSchedule, shifts, codes);
  if (!schedule) {
    error(
      'shiftSchedule',
      raw.shiftSchedule ? `"${raw.shiftSchedule}" is not a shift schedule (use Day or Night)` : 'Shift Schedule is required (Day or Night)',
    );
  }

  // Only a day with RG hours has a break (see breakdownShift).
  const breakMinutes = schedule?.end && regular ? (breaks.get(`${schedule.start}-${schedule.end}`) ?? 0) : 0;
  const placed = schedule && total !== null && total + breakMinutes <= 1440;
  const row: ParsedRow = {
    rowNumber,
    raw,
    employeeNo,
    workDate: cells.date,
    timeIn: placed ? schedule.start : null,
    timeOut: placed ? clockAfter(schedule.start, total + breakMinutes) : null,
    // Day and Night say when the shift starts, not when it ends, so lateness and undertime can't be told.
    scheduledIn: schedule?.end ? schedule.start : null,
    scheduledOut: schedule?.end ?? null,
    isRestDay: false,
    regularMinutes: regular,
    isReliever: schedule?.reliever ?? false,
    remarks: null,
    issues,
  };
  if (row.timeIn && row.timeOut) Object.assign(raw, { timeIn: row.timeIn, timeOut: row.timeOut });
  if (row.scheduledIn && row.scheduledOut) Object.assign(raw, { scheduledIn: row.scheduledIn, scheduledOut: row.scheduledOut });
  return row;
}

const headerKey = (v: Plain) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');

/** Finds the header row (within the first 10 rows) and maps each template column to its column number. */
function findHeader(ws: ExcelJS.Worksheet): { headerRow: number; columns: Map<DtrField, number> } | null {
  for (let r = 1; r <= Math.min(10, ws.rowCount); r++) {
    const columns = new Map<DtrField, number>();
    ws.getRow(r).eachCell((cell, col) => {
      const field = HEADER_ALIASES[headerKey(plainValue(cell.value))];
      if (field && !columns.has(field)) columns.set(field, col);
    });
    if (columns.has('employeeNo') && columns.has('date')) return { headerRow: r, columns };
  }
  return null;
}

export class SheetError extends Error {}

const tooManyRows = () => new SheetError(`The file has more than ${MAX_ROWS} rows. Split it by detachment or cut-off.`);

function readListSheet(ws: ExcelJS.Worksheet, header: NonNullable<ReturnType<typeof findHeader>>): ParsedSheet {
  const missing = REQUIRED.filter((f) => !header.columns.has(f));
  if (missing.length) {
    throw new SheetError(`Sheet "${ws.name}" is missing the column(s): ${missing.map((f) => DTR_FIELD_LABELS[f]).join(', ')}. Use the DTR template.`);
  }
  const rows: ParsedRow[] = [];
  let skipped = 0;
  for (let r = header.headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const cells: Partial<Record<DtrField, Plain>> = {};
    for (const [field, col] of header.columns) cells[field] = plainValue(row.getCell(col).value);
    const parsed = parseRow(r, cells);
    if (!parsed) {
      if (Object.values(cells).some((v) => text(v ?? null))) skipped++;
      continue;
    }
    rows.push(parsed);
    if (rows.length > MAX_ROWS) throw tooManyRows();
  }
  if (!rows.length) throw new SheetError(`Sheet "${ws.name}" has no rows with Time In and Time Out.`);
  return { layout: 'list', rows, skipped };
}

/** Headings of the guard columns of the one-row-per-guard layouts. */
const GUARD_ALIASES = {
  employeeid: 'employeeNo',
  employeeno: 'employeeNo',
  employeenumber: 'employeeNo',
  employeecode: 'employeeNo',
  empid: 'employeeNo',
  empno: 'employeeNo',
  empcode: 'employeeNo',
  id: 'employeeNo',
  idno: 'employeeNo',
  idnumber: 'employeeNo',
  staffid: 'employeeNo',
  staffno: 'employeeNo',
  badgeno: 'employeeNo',
  payrollno: 'employeeNo',
  name: 'employeeName',
  employee: 'employeeName',
  employeename: 'employeeName',
  employeefullname: 'employeeName',
  fullname: 'employeeName',
  completename: 'employeeName',
  guard: 'employeeName',
  guardname: 'employeeName',
  nameofguard: 'employeeName',
  nameofemployee: 'employeeName',
  staffname: 'employeeName',
  personnel: 'employeeName',
} as const;

type SummaryColumn = 'employeeNo' | 'employeeName' | 'shiftSchedule';
const SUMMARY_ALIASES: Record<string, SummaryColumn> = {
  ...GUARD_ALIASES,
  shiftschedule: 'shiftSchedule',
  schedule: 'shiftSchedule',
  shift: 'shiftSchedule',
};
const SUMMARY_LABELS: Record<SummaryColumn, string> = { employeeNo: 'Employee ID', employeeName: 'Name', shiftSchedule: 'Shift Schedule' };

export interface SummaryLayout {
  /** The row with the RG and OT headings; guard rows follow it. */
  headerRow: number;
  columns: Partial<Record<SummaryColumn, number>>;
  days: Array<{ date: string | null; rg: number; ot: number }>;
}

/**
 * Finds a DTR Summary's headings: a row (within the first 20) of RG/OT column pairs, each pair's
 * date in the rows just above it, and the guard columns to the left of the first pair.
 */
export function findSummaryLayout(ws: ExcelJS.Worksheet, period?: PeriodHint): SummaryLayout | null {
  const key = (r: number, c: number) => headerKey(plainValue(ws.getCell(r, c).value));
  for (let r = 1; r <= Math.min(20, ws.rowCount); r++) {
    const days: SummaryLayout['days'] = [];
    for (let c = 1; c < ws.columnCount; c++) {
      if (key(r, c) !== 'rg' || key(r, c + 1) !== 'ot') continue;
      let date: string | null = null;
      for (let above = r - 1; above >= Math.max(1, r - 4) && !date; above--) {
        date = readDayHeading(plainValue(ws.getCell(above, c).value), period) ?? readDayHeading(plainValue(ws.getCell(above, c + 1).value), period);
      }
      days.push({ date, rg: c, ot: c + 1 });
      c++;
    }
    if (!days.length) continue;
    const columns: SummaryLayout['columns'] = {};
    for (let hr = 1; hr <= r; hr++) {
      for (let c = 1; c < days[0]!.rg; c++) {
        const field = SUMMARY_ALIASES[key(hr, c)];
        if (field && !columns[field]) columns[field] = c;
      }
    }
    return { headerRow: r, columns, days };
  }
  return null;
}

function readSummarySheet(ws: ExcelJS.Worksheet, layout: SummaryLayout, options: ReadOptions): ParsedSheet {
  const { shifts, breaks, codes } = options;
  const missing = (['employeeNo', 'shiftSchedule'] as const).filter((f) => !layout.columns[f]);
  if (missing.length) {
    throw new SheetError(`Sheet "${ws.name}" is missing the column(s): ${missing.map((f) => SUMMARY_LABELS[f]).join(', ')}. Use the DTR template.`);
  }
  const firstDay = layout.days[0]!.rg;
  const rows: ParsedRow[] = [];
  const leave: ParsedLeave[] = [];
  let skipped = 0;
  for (let r = layout.headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const cell = (c: number | undefined) => (c ? plainValue(row.getCell(c).value) : null);
    // "Total # of Hours" ends the guard rows.
    let isTotal = false;
    for (let c = 1; c < firstDay; c++) isTotal ||= headerKey(cell(c)).startsWith('total');
    if (isTotal) break;
    const guard = {
      employeeNo: cell(layout.columns.employeeNo),
      employeeName: cell(layout.columns.employeeName),
      shiftSchedule: cell(layout.columns.shiftSchedule),
    };
    for (const day of layout.days) {
      // A leave code in the RG cell is a day (or hours) of leave, filed for approval on commit.
      const mark = readLeaveMark(cell(day.rg), options.leaveCodes);
      if (mark) {
        leave.push({ rowNumber: r, employeeNo: text(guard.employeeNo) || null, employeeName: text(guard.employeeName) || null, date: day.date, ...mark });
        continue;
      }
      const parsed = parseSummaryDay(r, { ...guard, date: day.date, regularHours: cell(day.rg), overtimeHours: cell(day.ot) }, shifts, breaks, codes);
      if (parsed === 'off') skipped++;
      else if (parsed) rows.push(parsed);
    }
    if (rows.length > MAX_ROWS) throw tooManyRows();
  }
  if (!rows.length && !leave.length) throw new SheetError(`Sheet "${ws.name}" has no RG or OT hours.`);
  return { layout: 'summary', rows, skipped, leave };
}

// --- Zen Hours ---

/** A heading as written, for matching category headings: "RD/SH/ LHD-OT" → "RD/SH/LHD-OT". */
const headingKey = (v: Plain) => text(v).toUpperCase().replace(/\s+/g, '').replace(/_/g, '-');

/** Category heading → category: the client's billing summary headings, and the codes. */
const CATEGORY_HEADINGS = new Map<string, HourCategory>(
  HourCategory.options.flatMap((c) => [
    [headingKey(BILLING_SUMMARY_HEADINGS[c]), c],
    [headingKey(HOUR_CATEGORY_INFO[c].label), c],
  ]),
);
/** Category headings that make a row the Zen Hours headings, so another sheet isn't taken for one. */
const MIN_CATEGORY_HEADINGS = 4;
/** Hours a day, on average over the cut-off, past which a guard's total is flagged. */
const LONG_DAY_HOURS = 16;

type ZenHoursColumn = 'employeeNo' | 'employeeName' | 'lastName' | 'firstName' | 'middleName' | 'position';
/** Zen Hours comes from a third-party system, so its name may also be split over several columns. */
const ZEN_HOURS_ALIASES: Record<string, ZenHoursColumn> = {
  ...GUARD_ALIASES,
  lastname: 'lastName',
  surname: 'lastName',
  familyname: 'lastName',
  firstname: 'firstName',
  givenname: 'firstName',
  middlename: 'middleName',
  middleinitial: 'middleName',
  mi: 'middleName',
  position: 'position',
  designation: 'position',
};

export interface ZenHoursLayout {
  /** The row with the category headings; guard rows follow it. */
  headerRow: number;
  columns: Partial<Record<ZenHoursColumn, number>>;
  categories: Array<{ category: HourCategory; col: number }>;
}

/**
 * Finds the Zen Hours headings: a row (within the first 20) of hour category headings, and the
 * guard columns to the left of the first one. Only the first set of categories is read: on the
 * client's billing summary the confirmed hours and the rates follow TOTAL RENDERED HOURS under the
 * same headings.
 */
export function findZenHoursLayout(ws: ExcelJS.Worksheet): ZenHoursLayout | null {
  for (let r = 1; r <= Math.min(20, ws.rowCount); r++) {
    const categories: ZenHoursLayout['categories'] = [];
    for (let c = 1; c <= ws.columnCount; c++) {
      const category = CATEGORY_HEADINGS.get(headingKey(plainValue(ws.getCell(r, c).value)));
      if (!category) continue;
      if (categories.some((x) => x.category === category)) break;
      categories.push({ category, col: c });
    }
    if (categories.length < MIN_CATEGORY_HEADINGS) continue;
    const columns: ZenHoursLayout['columns'] = {};
    for (let hr = 1; hr <= r; hr++) {
      for (let c = 1; c < categories[0]!.col; c++) {
        const field = ZEN_HOURS_ALIASES[headerKey(plainValue(ws.getCell(hr, c).value))];
        if (field && !columns[field]) columns[field] = c;
      }
    }
    return { headerRow: r, columns, categories };
  }
  return null;
}

export interface ZenHoursCells {
  employeeNo: Plain;
  employeeName: Plain;
  position: Plain;
  hours: Partial<Record<HourCategory, Plain>>;
}

/** A cut-off total → hours: 0 when blank or a dash (an accounting-format zero), null when unreadable. */
function readTotalHours(v: Plain): number | null {
  const h = readHours(v);
  if (h === 'off') return /^[-–—]+$/.test(text(v)) ? 0 : null;
  return h;
}

/**
 * One guard's row of a Zen Hours sheet → a row with the guard's hours per category for the
 * cut-off, and no date or times. Returns null for an empty row and "none" for a guard without hours.
 * Given the cut-off's length, a total no cut-off of that length can hold is an error.
 */
export function parseZenHoursRow(rowNumber: number, cells: ZenHoursCells, cutoffDays?: number): ParsedRow | 'none' | null {
  const issues: DtrIssue[] = [];
  const add = (severity: DtrIssue['severity']) => (field: DtrField | null, message: string) => issues.push({ field, message, severity });
  const error = add('error');
  const warning = add('warning');
  const raw: DtrRawRow = {};
  for (const field of ['employeeNo', 'employeeName', 'position'] as const) {
    const t = text(cells[field]);
    if (t) raw[field] = t;
  }

  // Hundredths of an hour, as the hours are kept, so the total adds up exactly.
  let cents = 0;
  for (const category of HourCategory.options) {
    const value = cells.hours[category] ?? null;
    const hours = readTotalHours(value);
    if (hours === null) {
      raw[category] = text(value);
      error(category, `"${raw[category]}" is not a number of hours`);
    } else if (Math.round(hours * 100) > 0) {
      const c = Math.round(hours * 100);
      raw[category] = String(c / 100);
      cents += c;
    }
  }
  // The billing summary's ADJUSTMENTS row is not a guard.
  const adjustments = !raw.employeeNo && /^adjustments?$/i.test(raw.employeeName ?? '');
  if (!HourCategory.options.some((c) => raw[c] !== undefined)) return raw.employeeNo || (raw.employeeName && !adjustments) ? 'none' : null;

  if (adjustments) {
    error('employeeName', "Hours on the Adjustments row belong to no guard. Add them to the guard's row.");
  } else if (!raw.employeeNo && !raw.employeeName) {
    error('employeeNo', 'Employee ID or Name is required');
  }
  if (cutoffDays) {
    const total = String(cents / 100);
    if (cents > cutoffDays * 24 * 100) error(null, `${total} hours is more than the ${cutoffDays} days of the cut-off hold`);
    else if (cents > cutoffDays * LONG_DAY_HOURS * 100) warning(null, `${total} hours is more than ${LONG_DAY_HOURS} hours a day over the cut-off`);
  }

  return {
    rowNumber,
    raw,
    employeeNo: raw.employeeNo ?? null,
    workDate: null,
    timeIn: null,
    timeOut: null,
    scheduledIn: null,
    scheduledOut: null,
    isRestDay: false,
    regularMinutes: null,
    isReliever: false,
    remarks: null,
    issues,
  };
}

const daysIn = (p: PeriodHint) => Math.round((Date.parse(`${p.endDate}T00:00:00Z`) - Date.parse(`${p.startDate}T00:00:00Z`)) / DAY_MS) + 1;

function readZenHoursSheet(ws: ExcelJS.Worksheet, layout: ZenHoursLayout, period?: PeriodHint): ParsedSheet {
  const { columns } = layout;
  if (!columns.employeeNo && !columns.employeeName && !columns.lastName) {
    throw new SheetError(`Sheet "${ws.name}" has no Employee ID or Name column. Use the Zen Hours template.`);
  }
  const firstHours = layout.categories[0]!.col;
  const rows: ParsedRow[] = [];
  let skipped = 0;
  for (let r = layout.headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    // Cells merged into the headings above (the billing summary's NAME and RWD run over two rows) are blank.
    const cell = (c: number | undefined) => {
      if (!c) return null;
      const x = row.getCell(c);
      return x.type === ExcelJS.ValueType.Merge ? null : plainValue(x.value);
    };
    // "TOTAL NO. OF HOURS" ends the guard rows.
    let isTotal = false;
    for (let c = 1; c < firstHours; c++) isTotal ||= headerKey(cell(c)).startsWith('total');
    if (isTotal) break;
    // The Name column, else Last, First Middle put together.
    const [last, first, middle] = [columns.lastName, columns.firstName, columns.middleName].map((c) => text(cell(c)));
    const parts = [last, [first, middle].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null;
    const parsed = parseZenHoursRow(
      r,
      {
        employeeNo: cell(columns.employeeNo),
        employeeName: cell(columns.employeeName) ?? parts,
        position: cell(columns.position),
        hours: Object.fromEntries(layout.categories.map(({ category, col }) => [category, cell(col)])),
      },
      period && daysIn(period),
    );
    if (parsed === 'none') skipped++;
    else if (parsed) rows.push(parsed);
    if (rows.length > MAX_ROWS) throw tooManyRows();
  }
  if (!rows.length) throw new SheetError(`Sheet "${ws.name}" has no hours.`);
  return { layout: 'zenHours', rows, skipped };
}

/**
 * Reads the DTR from the sheet named "DTR", else from the first sheet that is a DTR Summary, a
 * shift list, or Zen Hours.
 */
export async function readDtrWorkbook(data: Buffer, options: ReadOptions = {}): Promise<ParsedSheet> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(data as unknown as ArrayBuffer);
  } catch {
    throw new SheetError('The file could not be read. Upload an Excel workbook (.xlsx).');
  }
  const sheets = [...wb.worksheets].sort((a, b) => Number(b.name.trim().toUpperCase() === 'DTR') - Number(a.name.trim().toUpperCase() === 'DTR'));
  for (const ws of sheets) {
    const header = findHeader(ws);
    if (header) return readListSheet(ws, header);
    const summary = findSummaryLayout(ws, options.period);
    if (summary) return readSummarySheet(ws, summary, options);
    const zenHours = findZenHoursLayout(ws);
    if (zenHours) return readZenHoursSheet(ws, zenHours, options.period);
  }
  throw new SheetError(
    "No sheet is a DTR. Use the DTR template: Employee ID, Name and Shift Schedule (the guard's shift), then RG and OT hours under each date. " +
      'Or use the Zen Hours template: each guard with their hours per category (RWD, RWD-OT...) for the cut-off.',
  );
}
