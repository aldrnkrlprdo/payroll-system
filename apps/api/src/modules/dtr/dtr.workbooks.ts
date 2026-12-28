import { BILLING_SUMMARY_GROUPS, BILLING_SUMMARY_HEADINGS, DTR_FIELD_LABELS, DTR_FIELDS, HourCategory, type DtrField, type DtrIssue, type DtrListField, type DtrRawRow } from '@payroll/shared';
import ExcelJS from 'exceljs';
import type { ShiftStarts } from './dtr.sheet.js';

// The DTR templates given to the OICs and SICs, and the check report for an upload. The DTR
// template is the client's DTR Summary layout; the Zen Hours template is the hours part of the
// client's billing summary. A report uses the layout the file was uploaded in, so a corrected
// report can be uploaded again as it is.

const WIDTHS: Record<DtrListField, number> = {
  employeeNo: 14,
  employeeName: 30,
  date: 12,
  timeIn: 10,
  timeOut: 10,
  scheduledIn: 13,
  scheduledOut: 14,
  restDay: 10,
  remarks: 30,
};
const fill = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const HEADER_FILL = fill('FF202325');
const ERROR_FILL = fill('FFF8D7DA');
const WARNING_FILL = fill('FFFFF3CD');
const RG_FILL = fill('FFDDEBF7');
const OT_FILL = fill('FFFCE4D6');
const OFF_FILL = fill('FFD9D9D9');
const THIN: Partial<ExcelJS.Borders> = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };

const asDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8))}`;

function datesBetween(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  for (let d = asDate(startDate); d <= asDate(endDate); d.setUTCDate(d.getUTCDate() + 1)) dates.push(d.toISOString().slice(0, 10));
  return dates;
}

// --- DTR Summary layout ---

/** Columns before the first day: No., Employee ID, Name, Shift Schedule, Position. */
const FIRST_DAY_COL = 6;
const HEADER_ROWS = 4;
/** Day columns when the cut-off isn't known: the longest half-month. */
const BLANK_DAYS = 16;

interface SummaryGuard {
  employeeNo?: string;
  name?: string;
  schedule?: string;
  position?: string;
  /** RG and OT per date, as entered. */
  days?: ReadonlyMap<string, { rg?: string; ot?: string }>;
  /** Dates outside the guard's assignment to the detachment, shaded. */
  offDates?: ReadonlySet<string>;
}

interface SummarySheet {
  ws: ExcelJS.Worksheet;
  /** Sheet row of guards[i]. */
  rowOf: (i: number) => number;
  /** RG and OT columns of a date, if the sheet has it. */
  dayCols: (date: string) => { rg: number; ot: number } | undefined;
  /** The column after the totals: Signature in the template, Issues in a report. */
  lastCol: number;
}

const colLetter = (c: number) => {
  let s = '';
  for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** A cell value for hours: a number when it reads as one, else the text as entered; blank for 0. */
function hoursValue(v: string | undefined): ExcelJS.CellValue {
  if (!v) return null;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v) || null;
  return v;
}

function addSummarySheet(
  wb: ExcelJS.Workbook,
  input: { title: string; dates: ReadonlyArray<string | null>; guards: readonly SummaryGuard[]; blankRows: number; lastHeader: string; lastWidth: number },
): SummarySheet {
  const ws = wb.addWorksheet('DTR', {
    views: [{ state: 'frozen', xSplit: FIRST_DAY_COL - 1, ySplit: HEADER_ROWS }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  const { dates } = input;
  const lastDayCol = FIRST_DAY_COL + dates.length * 2 - 1;
  const totalCol = lastDayCol + 1; // RG HRS, OT HRS, TO HRS, DAYS
  const lastCol = totalCol + 4;
  const firstRow = HEADER_ROWS + 1;
  const lastRow = firstRow + input.guards.length + input.blankRows - 1;
  const L = colLetter;

  [5, 14, 30, 16, 16].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  for (let c = FIRST_DAY_COL; c <= lastDayCol; c++) ws.getColumn(c).width = 5.5;
  for (let c = totalCol; c < lastCol; c++) ws.getColumn(c).width = 8;
  ws.getColumn(lastCol).width = input.lastWidth;

  ws.getCell(1, 1).value = input.title;
  ws.getCell(1, 1).font = { bold: true, size: 12 };

  const header = (r: number, c: number, value: ExcelJS.CellValue, mergeTo?: { r: number; c: number }) => {
    if (mergeTo) ws.mergeCells(r, c, mergeTo.r, mergeTo.c);
    const cell = ws.getCell(r, c);
    cell.value = value;
    cell.font = { bold: true, size: 9 };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  };
  ['No.', 'Employee ID', 'Name', 'Shift Schedule', 'Position'].forEach((h, i) => header(2, i + 1, h, { r: HEADER_ROWS, c: i + 1 }));
  dates.forEach((date, i) => {
    const c = FIRST_DAY_COL + i * 2;
    header(2, c, date ? WEEKDAYS[asDate(date).getUTCDay()]! : null, { r: 2, c: c + 1 });
    header(3, c, date ? asDate(date) : null, { r: 3, c: c + 1 });
    ws.getCell(3, c).numFmt = 'd-mmm';
    header(4, c, 'RG');
    header(4, c + 1, 'OT');
    ws.getCell(4, c).fill = RG_FILL;
    ws.getCell(4, c + 1).fill = OT_FILL;
  });
  ['RG HRS', 'OT HRS', 'TO HRS', 'DAYS', input.lastHeader].forEach((h, i) => header(2, totalCol + i, h, { r: HEADER_ROWS, c: totalCol + i }));

  const headings = `$${L(FIRST_DAY_COL)}$${HEADER_ROWS}:$${L(lastDayCol)}$${HEADER_ROWS}`;
  for (let r = firstRow; r <= lastRow; r++) {
    const g = input.guards[r - firstRow];
    const row = ws.getRow(r);
    row.getCell(1).value = r - firstRow + 1;
    if (g) {
      row.getCell(2).value = g.employeeNo ?? null;
      row.getCell(3).value = g.name ?? null;
      row.getCell(4).value = g.schedule ?? null;
      row.getCell(5).value = g.position ?? null;
    }
    dates.forEach((date, i) => {
      const c = FIRST_DAY_COL + i * 2;
      const entered = date ? g?.days?.get(date) : undefined;
      row.getCell(c).value = hoursValue(entered?.rg);
      row.getCell(c + 1).value = hoursValue(entered?.ot);
      const off = date && g?.offDates?.has(date);
      row.getCell(c).fill = off ? OFF_FILL : RG_FILL;
      row.getCell(c + 1).fill = off ? OFF_FILL : OT_FILL;
    });
    const span = `${L(FIRST_DAY_COL)}${r}:${L(lastDayCol)}${r}`;
    row.getCell(totalCol).value = { formula: `SUMIF(${headings},"RG",${span})` };
    row.getCell(totalCol + 1).value = { formula: `SUMIF(${headings},"OT",${span})` };
    row.getCell(totalCol + 2).value = { formula: `${L(totalCol)}${r}+${L(totalCol + 1)}${r}` };
    row.getCell(totalCol + 3).value = { formula: `COUNTIFS(${headings},"RG",${span},">0")` };
  }

  // Totals. "Total # of Hours" also tells the upload where the guard rows end.
  const hoursRow = ws.getRow(lastRow + 1);
  const daysRow = ws.getRow(lastRow + 2);
  hoursRow.getCell(3).value = 'Total # of Hours';
  daysRow.getCell(3).value = 'Total # of Days';
  for (let c = FIRST_DAY_COL; c < lastCol; c++) {
    hoursRow.getCell(c).value = { formula: `SUM(${L(c)}${firstRow}:${L(c)}${lastRow})` };
    if (c <= lastDayCol && (c - FIRST_DAY_COL) % 2 === 0) daysRow.getCell(c).value = { formula: `COUNTIF(${L(c)}${firstRow}:${L(c)}${lastRow},">0")` };
  }
  for (const row of [hoursRow, daysRow]) row.font = { bold: true, size: 9 };

  for (let r = 2; r <= lastRow + 2; r++) {
    for (let c = 1; c <= lastCol; c++) ws.getCell(r, c).border = THIN;
  }
  for (let r = firstRow; r <= lastRow; r++) ws.getRow(r).font = { size: 9 };

  const dateCol = new Map(dates.flatMap((d, i) => (d ? [[d, FIRST_DAY_COL + i * 2] as const] : [])));
  return {
    ws,
    rowOf: (i) => firstRow + i,
    dayCols: (date) => {
      const rg = dateCol.get(date);
      return rg ? { rg, ot: rg + 1 } : undefined;
    },
    lastCol,
  };
}

/** The Shift Schedule choices when Settings lists no shifts, as in the client's own template. */
const DAY_NIGHT_CHOICES = ['Day', 'Night'];

/** The leave codes in Settings and a day's hours, for the Leave part of the instructions. */
export interface LeaveHelp {
  codes: ReadonlyArray<{ code: string; name: string }>;
  hoursPerDay: number;
}

/** Instruction lines set in bold: the headings. */
const LEAVE_HEADING = 'Leave';

/** How to enter leave in a DTR Summary: a leave code in the day's RG cell. */
function leaveInstructions(leave: LeaveHelp | undefined): string[] {
  const h = leave?.hoursPerDay ?? 8;
  const codes = leave?.codes.length ? leave.codes : [{ code: 'VL', name: 'Vacation leave' }, { code: 'SL', name: 'Sick leave' }];
  const [first, second] = [codes[0]!.code, (codes[1] ?? codes[0]!).code];
  return [
    '',
    LEAVE_HEADING,
    "Type the leave code in the RG cell of the leave day and leave its OT cell blank. A code alone is a whole day; a code with a number is that many hours of leave.",
    `  ${first}  →  ${codes[0]!.name}, a whole day (${h} hours)`,
    `  ${first} 4  (or ${first}4)  →  4 hours of ${codes[0]!.name.toLowerCase()}`,
    `  ${second}  →  ${(codes[1] ?? codes[0]!).name}, a whole day;  ${second} 4  →  4 hours`,
    `Leave codes (Settings → Leave codes): ${codes.map((c) => `${c.code} = ${c.name}`).join(', ')}. Capital or small letters both work.`,
    `Up to ${h} hours of leave a day; more is an error, and the file can't be committed until it is corrected.`,
    'Example: RG 8 and OT 4 on Nov 3, VL on Nov 4 and SL 4 on Nov 5 are a 12-hour shift, a whole day of vacation leave and 4 hours of sick leave.',
    "A day holds either hours worked or leave. For a half day worked and a half day of leave, enter the hours worked here and file the leave half on DTR Entry.",
    'L and LEAVE are not leave codes: like RD, OFF, A and AWOL they are read as a day not worked and skipped.',
    'After the upload, the import page lists the leave. Committing files it for approval in DTR Review; once approved, it is in the Leave Summary and payroll.',
  ];
}

const instructions = (shifts: ShiftStarts | undefined, listed: boolean, leave?: LeaveHelp) => [
  'How to fill in the DTR Summary',
  '',
  'One row per guard. The guards assigned to the detachment are already listed; add a guard covering this post in an empty row with their Employee ID.',
  `${
    listed
      ? "Shift Schedule: the guard's shift. A shift with a code can also be entered as the code alone, e.g. D1."
      : `Shift Schedule: Day or Night. ${
          shifts
            ? `At this detachment the Day shift starts at ${shifts.day} and the Night shift at ${shifts.night}.`
            : 'Day and Night start at the times set on the detachment.'
        }`
  } Each day's hours are counted from the start of the shift, so night hours (10PM to 6AM) get the night differential.`,
  "RG: regular hours worked that day (normally 8). OT: overtime hours. A night shift's hours go under the date the shift started.",
  'Leave RG and OT blank for days not worked. RD, OFF, A, AWOL and L are also read as not worked. For leave, see Leave below.',
  'Gray cells are dates the guard is not assigned to the detachment. Hours there are accepted but flagged for review.',
  "Holidays come from the holiday calendar; they don't need to be marked.",
  'Keep the dates and the RG/OT headings as they are. Rows below "Total # of Hours" are not read.',
  ...leaveInstructions(leave),
];

export interface TemplateInput {
  title: string;
  period?: { startDate: string; endDate: string };
  /** The detachment's shift times, stated in the instructions. */
  shifts?: ShiftStarts;
  /** The shifts in Settings, e.g. "D1 (6:00 AM - 6:00 PM)": the Shift Schedule choices (Day and Night when there are none). */
  shiftLabels?: string[];
  /** The leave codes in Settings and a day's hours, for the instructions on entering leave. */
  leave?: LeaveHelp;
  guards: Array<{ employeeNo: string; name: string; position: string; from: string; to: string | null }>;
}

/** The DTR Summary, prefilled with the detachment's guards and the cut-off's dates when both are known. */
export async function buildTemplate(input: TemplateInput): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Payroll System';
  wb.calcProperties.fullCalcOnLoad = true;
  const dates = input.period ? datesBetween(input.period.startDate, input.period.endDate) : Array<null>(BLANK_DAYS).fill(null);

  // A guard with several assignments in the cut-off gets one row.
  const byNo = new Map<string, { guard: SummaryGuard; ranges: Array<[string, string | null]> }>();
  for (const g of input.guards) {
    const seen = byNo.get(g.employeeNo);
    if (seen) seen.ranges.push([g.from, g.to]);
    else byNo.set(g.employeeNo, { guard: { employeeNo: g.employeeNo, name: g.name, position: g.position }, ranges: [[g.from, g.to]] });
  }
  const guards = [...byNo.values()].map(({ guard, ranges }) => ({
    ...guard,
    offDates: new Set(dates.filter((d): d is string => d !== null && !ranges.some(([from, to]) => d >= from && (!to || d <= to)))),
  }));

  const { ws, lastCol } = addSummarySheet(wb, { title: input.title, dates, guards, blankRows: 20, lastHeader: 'SIGNATURE', lastWidth: 18 });
  const listed = Boolean(input.shiftLabels?.length);
  const choices = listed ? input.shiftLabels! : DAY_NIGHT_CHOICES;
  const footer = ws.rowCount + 2; // the sheet ends with the two total rows
  for (let r = HEADER_ROWS + 1; r <= footer - 4; r++) {
    ws.getCell(r, 4).dataValidation = {
      type: 'list',
      allowBlank: true,
      // On a hidden sheet: a list typed into the validation can't pass 255 characters.
      formulae: [`Lists!$A$1:$A$${choices.length}`],
      showErrorMessage: true,
      errorTitle: 'Shift Schedule',
      error: 'Choose a shift from the list.',
    };
  }
  ws.getCell(footer, 2).value = 'Prepared By:';
  ws.getCell(footer, 8).value = 'Noted By:';
  ws.getCell(footer, lastCol - 1).value = 'Total Guards:';
  ws.getCell(footer, lastCol).value = { formula: `COUNTA(B${HEADER_ROWS + 1}:B${footer - 4})` };
  for (const c of [2, 8, lastCol - 1]) ws.getCell(footer, c).font = { bold: true, size: 9 };
  for (const [from, to] of [[2, 4], [8, 16]] as const) {
    for (let c = from; c <= to; c++) ws.getCell(footer + 2, c).border = { bottom: { style: 'thin' } };
  }

  const help = wb.addWorksheet('Instructions');
  help.getColumn(1).width = 120;
  help.addRow([input.title]).font = { bold: true, size: 13 };
  for (const line of instructions(input.shifts, listed, input.leave)) {
    const row = help.addRow([line]);
    row.alignment = { wrapText: true };
    if (line === LEAVE_HEADING) row.font = { bold: true };
  }
  help.getRow(2).font = { bold: true };

  const lists = wb.addWorksheet('Lists', { state: 'hidden' });
  choices.forEach((c, i) => (lists.getCell(i + 1, 1).value = c));

  return Buffer.from(await wb.xlsx.writeBuffer());
}

export interface ReportRow {
  rowNumber: number;
  raw: DtrRawRow;
  issues: DtrIssue[];
}

/** Warnings first, so an error on the same cell wins. */
const bySeverity = (issues: readonly DtrIssue[]) => [...issues].sort((a, b) => Number(a.severity === 'error') - Number(b.severity === 'error'));
const hasError = (issues: readonly DtrIssue[]) => issues.some((i) => i.severity === 'error');

/** Guard columns of the DTR Summary that an issue can point at. */
const GUARD_COLS: Partial<Record<DtrField, number>> = { employeeNo: 2, employeeName: 3, shiftSchedule: 4, scheduledIn: 4, scheduledOut: 4 };

/**
 * A DTR Summary upload with its problems: the guards' rows as uploaded, problem cells in red
 * (errors) or yellow (warnings) with the messages as cell notes, and an Issues column.
 */
export async function buildSummaryReport(input: { title: string; period: { startDate: string; endDate: string }; rows: readonly ReportRow[] }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Payroll System';
  wb.calcProperties.fullCalcOnLoad = true;

  // One staged row per guard-day; the sheet row tells which guard row it came from.
  const groups = new Map<number, ReportRow[]>();
  for (const r of input.rows) groups.set(r.rowNumber, [...(groups.get(r.rowNumber) ?? []), r]);
  const rowDates = input.rows.map((r) => r.raw.date).filter((d): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d));
  const dates = [...new Set([...datesBetween(input.period.startDate, input.period.endDate), ...rowDates])].sort();
  const list = [...groups.values()];
  const guards: SummaryGuard[] = list.map((days) => {
    const raw = days[0]!.raw;
    return {
      employeeNo: raw.employeeNo,
      name: raw.employeeName,
      schedule: raw.shiftSchedule,
      days: new Map(days.filter((d) => d.raw.date).map((d) => [d.raw.date!, { rg: d.raw.regularHours, ot: d.raw.overtimeHours }])),
    };
  });
  const sheet = addSummarySheet(wb, { title: input.title, dates, guards, blankRows: 0, lastHeader: 'Issues', lastWidth: 80 });

  list.forEach((days, i) => {
    const row = sheet.ws.getRow(sheet.rowOf(i));
    const notes = new Map<number, Set<string>>();
    const messages = new Map<string, string[]>();
    for (const day of days) {
      const cols = day.raw.date ? sheet.dayCols(day.raw.date) : undefined;
      for (const issue of bySeverity(day.issues)) {
        const col =
          GUARD_COLS[issue.field ?? 'remarks'] ??
          (issue.field === 'overtimeHours' || issue.field === 'timeOut' ? cols?.ot : cols?.rg);
        if (col) {
          row.getCell(col).fill = issue.severity === 'error' ? ERROR_FILL : WARNING_FILL;
          notes.set(col, (notes.get(col) ?? new Set()).add(issue.message));
        }
        messages.set(issue.message, [...(messages.get(issue.message) ?? []), ...(day.raw.date ? [day.raw.date] : [])]);
      }
    }
    for (const [col, set] of notes) row.getCell(col).note = [...set].join('\n');
    // A message on every day of the row is about the guard; otherwise list its dates.
    const issues = [...messages].map(([message, on]) => {
      const unique = [...new Set(on)];
      return unique.length === 0 || unique.length === days.length ? message : `${message} (${unique.map(shortDate).join(', ')})`;
    });
    const cell = row.getCell(sheet.lastCol);
    cell.value = issues.join('; ') || null;
    cell.alignment = { wrapText: true, vertical: 'top' };
    const all = days.flatMap((d) => d.issues);
    if (all.length) cell.fill = hasError(all) ? ERROR_FILL : WARNING_FILL;
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// --- Zen Hours layout (one row per guard, hours per category for the cut-off) ---

/** Employee ID, NAME and POSITION, then the categories: NAME onwards is the billing summary's order, so its block pastes in at column B. */
const ZEN_FIRST_HOURS_COL = 4;
const ZEN_HEADER_ROWS = 4;
const HEADING_FILL = fill('FFE6E3DD');

interface ZenHoursGuard {
  employeeNo?: string;
  name?: string;
  position?: string;
  hours?: Partial<Record<HourCategory, string>>;
}

function addZenHoursSheet(wb: ExcelJS.Workbook, input: { title: string; guards: readonly ZenHoursGuard[]; blankRows: number; issues: boolean }) {
  const ws = wb.addWorksheet('Zen Hours', {
    views: [{ state: 'frozen', xSplit: ZEN_FIRST_HOURS_COL - 1, ySplit: ZEN_HEADER_ROWS }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  const cats = HourCategory.options;
  const colOf = (c: HourCategory) => ZEN_FIRST_HOURS_COL + cats.indexOf(c);
  const lastHoursCol = ZEN_FIRST_HOURS_COL + cats.length - 1;
  const totalCol = lastHoursCol + 1;
  const lastCol = input.issues ? totalCol + 1 : totalCol;
  const firstRow = ZEN_HEADER_ROWS + 1;
  const lastRow = firstRow + input.guards.length + input.blankRows - 1;
  const L = colLetter;

  [14, 32, 16].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  for (let c = ZEN_FIRST_HOURS_COL; c <= totalCol; c++) ws.getColumn(c).width = 9;
  if (input.issues) ws.getColumn(lastCol).width = 80;

  ws.getCell(1, 1).value = input.title;
  ws.getCell(1, 1).font = { bold: true, size: 12 };

  const header = (r: number, c: number, value: ExcelJS.CellValue, mergeTo: { r: number; c: number }) => {
    if (mergeTo.r !== r || mergeTo.c !== c) ws.mergeCells(r, c, mergeTo.r, mergeTo.c);
    const cell = ws.getCell(r, c);
    cell.value = value;
    cell.font = { bold: true, size: 9 };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  };
  ['Employee ID', 'NAME', 'POSITION'].forEach((h, i) => header(2, i + 1, h, { r: ZEN_HEADER_ROWS, c: i + 1 }));
  header(2, ZEN_FIRST_HOURS_COL, 'TOTAL RENDERED HOURS', { r: 2, c: lastHoursCol });
  let c = ZEN_FIRST_HOURS_COL;
  for (const [heading, span] of BILLING_SUMMARY_GROUPS) {
    header(3, c, heading, { r: 3, c: c + span - 1 });
    c += span;
  }
  cats.forEach((cat) => header(4, colOf(cat), BILLING_SUMMARY_HEADINGS[cat], { r: 4, c: colOf(cat) }));
  header(2, totalCol, 'TOTAL', { r: ZEN_HEADER_ROWS, c: totalCol });
  if (input.issues) header(2, lastCol, 'Issues', { r: ZEN_HEADER_ROWS, c: lastCol });
  for (let r = 2; r <= ZEN_HEADER_ROWS; r++) for (let k = 1; k <= lastCol; k++) ws.getCell(r, k).fill = HEADING_FILL;

  for (let r = firstRow; r <= lastRow; r++) {
    const g = input.guards[r - firstRow];
    const row = ws.getRow(r);
    if (g) {
      row.getCell(1).value = g.employeeNo ?? null;
      row.getCell(2).value = g.name ?? null;
      row.getCell(3).value = g.position ?? null;
      for (const cat of cats) row.getCell(colOf(cat)).value = hoursValue(g.hours?.[cat]);
    }
    row.getCell(totalCol).value = { formula: `SUM(${L(ZEN_FIRST_HOURS_COL)}${r}:${L(lastHoursCol)}${r})` };
    row.font = { size: 9 };
  }

  // "TOTAL NO. OF HOURS", as on the billing summary, also tells the upload where the guard rows end.
  const totals = ws.getRow(lastRow + 1);
  totals.getCell(2).value = 'TOTAL NO. OF HOURS';
  for (let k = ZEN_FIRST_HOURS_COL; k <= totalCol; k++) totals.getCell(k).value = { formula: `SUM(${L(k)}${firstRow}:${L(k)}${lastRow})` };
  totals.font = { bold: true, size: 9 };

  for (let r = 2; r <= lastRow + 1; r++) for (let k = 1; k <= lastCol; k++) ws.getCell(r, k).border = THIN;
  return { ws, rowOf: (i: number) => firstRow + i, colOf, totalCol, lastCol };
}

const ZEN_INSTRUCTIONS = [
  'How to fill in Zen Hours',
  '',
  "One row per guard with their hours for the whole cut-off in each category, as in TOTAL RENDERED HOURS on the client's billing summary. The guards assigned to the detachment are already listed; add others in the empty rows.",
  "To copy from a billing summary, paste its NAME to RDN-OT columns over column B (NAME) here. Clear the Employee ID column first unless the IDs still match the names: a guard without an Employee ID is found by name, and a name that doesn't match its Employee ID is an error.",
  "The client's billing summary can also be uploaded as it is. Only its TOTAL RENDERED HOURS are read; confirmed hours and rates are not.",
  "Categories: RWD and RWN are regular day and night hours, -OT is overtime. RH is a regular holiday and RD/SH/LHD a special holiday. Night (N) hours are from 10PM to 6AM. A guard's rest day is a regular day: hours under RDRH, RD-SH/LHD and RD are counted as RH, RD/SH/LHD and RW hours.",
  "The hours are used as entered: they are not split by date, and holidays and night hours are not worked out again. A guard can't have both Zen Hours and a DTR Summary at the same detachment in one cut-off.",
  'Leave a cell blank or 0 for no hours. Rows below "TOTAL NO. OF HOURS" are not read.',
  'Leave (VL, SL…) is not entered here: Zen Hours are totals for the cut-off, with no days to mark. File it on DTR Entry; it then goes to DTR Review for approval.',
];

export interface ZenHoursTemplateInput {
  title: string;
  guards: Array<{ employeeNo: string; name: string; position: string }>;
}

/** The Zen Hours template, prefilled with the detachment's guards when known. */
export async function buildZenHoursTemplate(input: ZenHoursTemplateInput): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Payroll System';
  wb.calcProperties.fullCalcOnLoad = true;
  // A guard with several assignments in the cut-off gets one row.
  const guards = [...new Map(input.guards.map((g) => [g.employeeNo, g])).values()];
  addZenHoursSheet(wb, { title: input.title, guards, blankRows: 20, issues: false });

  const help = wb.addWorksheet('Instructions');
  help.getColumn(1).width = 120;
  help.addRow([input.title]).font = { bold: true, size: 13 };
  for (const line of ZEN_INSTRUCTIONS) help.addRow([line]).alignment = { wrapText: true };
  help.getRow(2).font = { bold: true };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Guard columns of the Zen Hours sheet that an issue can point at. */
const ZEN_GUARD_COLS: Partial<Record<DtrField, number>> = { employeeNo: 1, employeeName: 2, position: 3 };

/** A Zen Hours upload with its problems marked as in buildSummaryReport, uploadable again as it is. */
export async function buildZenHoursReport(input: { title: string; rows: readonly ReportRow[] }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Payroll System';
  wb.calcProperties.fullCalcOnLoad = true;
  const guards = input.rows.map(({ raw }) => ({
    employeeNo: raw.employeeNo,
    name: raw.employeeName,
    position: raw.position,
    hours: Object.fromEntries(HourCategory.options.map((c) => [c, raw[c]])),
  }));
  const sheet = addZenHoursSheet(wb, { title: input.title, guards, blankRows: 0, issues: true });

  input.rows.forEach((r, i) => {
    const row = sheet.ws.getRow(sheet.rowOf(i));
    const notes = new Map<number, Set<string>>();
    for (const issue of bySeverity(r.issues)) {
      const field = issue.field;
      const col = field && HourCategory.safeParse(field).success ? sheet.colOf(field as HourCategory) : field ? ZEN_GUARD_COLS[field] : sheet.totalCol;
      if (!col) continue;
      row.getCell(col).fill = issue.severity === 'error' ? ERROR_FILL : WARNING_FILL;
      notes.set(col, (notes.get(col) ?? new Set()).add(issue.message));
    }
    for (const [col, set] of notes) row.getCell(col).note = [...set].join('\n');
    const cell = row.getCell(sheet.lastCol);
    cell.value = [...new Set(r.issues.map((x) => x.message))].join('; ') || null;
    cell.alignment = { wrapText: true, vertical: 'top' };
    if (r.issues.length) cell.fill = hasError(r.issues) ? ERROR_FILL : WARNING_FILL;
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// --- Shift list layout (one row per shift) ---

function addDtrSheet(wb: ExcelJS.Workbook, extraColumns: { before?: string; after?: string } = {}) {
  const ws = wb.addWorksheet('DTR', { views: [{ state: 'frozen', ySplit: 1 }] });
  const columns: Array<Partial<ExcelJS.Column>> = DTR_FIELDS.map((f) => ({ header: DTR_FIELD_LABELS[f], key: f, width: WIDTHS[f] }));
  if (extraColumns.before) columns.unshift({ header: extraColumns.before, key: 'before', width: 6 });
  if (extraColumns.after) columns.push({ header: extraColumns.after, key: 'after', width: 70 });
  ws.columns = columns;
  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.eachCell((c) => (c.fill = HEADER_FILL));
  for (const f of ['timeIn', 'timeOut', 'scheduledIn', 'scheduledOut'] as const) ws.getColumn(f).numFmt = 'hh:mm';
  ws.getColumn('date').numFmt = 'yyyy-mm-dd';
  return ws;
}

/** A shift list upload with its problems: cells with an error in red, warnings in yellow. */
export async function buildReport(rows: readonly ReportRow[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Payroll System';
  const ws = addDtrSheet(wb, { before: 'Row', after: 'Issues' });
  for (const r of rows) {
    const row = ws.addRow({ before: r.rowNumber, ...r.raw, after: r.issues.map((i) => i.message).join('; ') });
    for (const issue of bySeverity(r.issues)) {
      const key = issue.field && (DTR_FIELDS as readonly string[]).includes(issue.field) ? issue.field : 'after';
      row.getCell(key).fill = issue.severity === 'error' ? ERROR_FILL : WARNING_FILL;
    }
    if (r.issues.length) row.getCell('after').fill = hasError(r.issues) ? ERROR_FILL : WARNING_FILL;
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
