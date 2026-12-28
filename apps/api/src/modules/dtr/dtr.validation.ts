import { breakdownShift, dec, parseClock, shiftSpan, type Dec } from '@payroll/payroll-engine';
import { dayTypeFor, EMPLOYMENT_STATUS_LABELS, HOUR_CATEGORY_INFO, HourCategory, isSummaryRow, normalizeEmployeeNo, notOnTimekeeping, withoutRestDays, type DayType, type DtrIssue, type DtrRawRow } from '@payroll/shared';
import type { Prisma, PrismaClient } from '@prisma/client';
import { isoDate, toDate } from '../../shared/format.js';
import { getSettings } from '../../shared/settings.js';
import { idDigits, idKey, matchName, nameKey, scoreName } from './dtr.names.js';
import type { ParsedLeave, ParsedRow } from './dtr.sheet.js';

type Db = Prisma.TransactionClient | PrismaClient;

export interface ValidatedRow extends ParsedRow {
  employeeId: number | null;
  /** The employee's name when they are not on timekeeping: the upload skips the row. */
  noDtr?: string;
}

export interface ValidationContext {
  period: { startDate: string; endDate: string };
  /** clientId: whose hand-made matches (employee_aliases) a Zen Hours upload uses. */
  detachment: { id: number; name: string; clientId: number };
}

const DAY_MINUTES = 1440;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
const addDays = (iso: string, n: number) => isoDate(new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000))!;
const letters = (s: string) => s.toUpperCase().replace(/[^A-Z]/g, '');
const INACTIVE = new Set(['RESIGNED', 'RETIRED', 'TERMINATED', 'AWOL']);

/** Staff paid fixed days every cut-off are not on timekeeping: a DTR row for one is an error. */

/** A day of leave from an upload, checked: what commit files for approval when it has no errors. */
export interface ValidatedLeave {
  rowNumber: number;
  /** As written in the file. */
  employeeNo: string | null;
  employeeId: number | null;
  employeeName: string | null;
  date: string | null;
  code: string;
  /** Hours of leave: as written after the code, or a whole day's. */
  hours: string;
  issues: DtrIssue[];
}

/**
 * Checks an upload's leave: the employee is in the masterfile, the day is in the cut-off, and the
 * hours are a day's at most (Settings → Payroll). Leave of staff not on timekeeping is left out,
 * like their DTR rows.
 */
export async function validateLeave(db: Db, ctx: ValidationContext, leave: readonly ParsedLeave[]): Promise<{ leave: ValidatedLeave[]; noDtr: string[] }> {
  if (!leave.length) return { leave: [], noDtr: [] };
  const { payroll } = await getSettings(db);
  const { startDate, endDate } = ctx.period;
  const numbers = new Set(leave.map((l) => l.employeeNo).filter((n): n is string => Boolean(n)).map(normalizeEmployeeNo));
  const employees = (
    await db.employee.findMany({
      where: { employeeNo: { not: null } },
      select: { id: true, employeeNo: true, lastName: true, firstName: true, status: true, group: true },
    })
  ).filter((e) => numbers.has(normalizeEmployeeNo(e.employeeNo)));
  const byNumber = new Map(employees.map((e) => [normalizeEmployeeNo(e.employeeNo), e]));
  const out: ValidatedLeave[] = [];
  const noDtr = new Set<string>();
  const seen = new Set<string>();
  for (const l of leave) {
    const issues: DtrIssue[] = [];
    const error = (field: DtrIssue['field'], message: string) => issues.push({ field, message, severity: 'error' });
    const hours = l.hours ?? payroll.hoursPerDay;
    if (!l.employeeNo) error('employeeNo', 'Employee ID is required');
    if (!l.date) error('date', 'The date above these RG/OT columns could not be read');
    else if (l.date < startDate || l.date > endDate) error('date', `Date is outside the cut-off (${startDate} to ${endDate})`);
    if (hours <= 0 || hours > payroll.hoursPerDay) error('regularHours', `Leave is up to ${payroll.hoursPerDay} hours a day`);
    const emp = l.employeeNo ? byNumber.get(normalizeEmployeeNo(l.employeeNo)) : undefined;
    if (l.employeeNo && !emp) error('employeeNo', `Employee No "${l.employeeNo}" is not in the masterfile`);
    if (emp && notOnTimekeeping(emp, payroll.officerEmployeeNos)) {
      noDtr.add(`${emp.lastName}, ${emp.firstName}`);
      continue;
    }
    if (emp && INACTIVE.has(emp.status)) {
      issues.push({ field: 'employeeNo', message: `${EMPLOYMENT_STATUS_LABELS[emp.status as keyof typeof EMPLOYMENT_STATUS_LABELS] ?? emp.status} in the masterfile`, severity: 'warning' });
    }
    const key = `${emp?.id ?? l.employeeNo}|${l.date}|${l.code}`;
    if (seen.has(key)) error('regularHours', `${l.code} on ${l.date} is entered twice`);
    seen.add(key);
    out.push({
      rowNumber: l.rowNumber,
      employeeNo: l.employeeNo,
      employeeId: emp?.id ?? null,
      employeeName: emp ? `${emp.lastName}, ${emp.firstName}` : l.employeeName,
      date: l.date,
      code: l.code,
      hours: hours.toFixed(2),
      issues,
    });
  }
  return { leave: out, noDtr: [...noDtr] };
}

/** A shift as minutes since 1970-01-01 00:00, so shifts on different dates can be compared. */
export function absoluteSpan(workDate: string, timeIn: string, timeOut: string): { start: number; end: number } {
  const { start, end } = shiftSpan(timeIn, timeOut);
  const base = dayNumber(workDate) * DAY_MINUTES;
  return { start: base + start, end: base + end };
}

export interface ShiftRef {
  employeeId: number;
  start: number;
  end: number;
  /** Set for rows of the file being validated. */
  rowNumber?: number;
  /** Set for shifts already in the DTR. */
  existing?: { importId: number | null; workDate: string; timeIn: string; timeOut: string };
}

/**
 * For each row of the file, the shift it collides with: an earlier row of the same file, or a
 * shift already in the DTR. Rows are only reported against earlier rows, so a pair is flagged once.
 */
export function findOverlaps(shifts: readonly ShiftRef[]): Map<number, ShiftRef> {
  const found = new Map<number, ShiftRef>();
  const byEmployee = new Map<number, ShiftRef[]>();
  for (const s of shifts) byEmployee.set(s.employeeId, [...(byEmployee.get(s.employeeId) ?? []), s]);
  for (const list of byEmployee.values()) {
    for (const row of list) {
      if (row.rowNumber === undefined) continue;
      const other = list.find(
        (s) => s !== row && s.start < row.end && row.start < s.end && (s.existing || s.rowNumber! < row.rowNumber!),
      );
      if (other) found.set(row.rowNumber, other);
    }
  }
  return found;
}

/** Adds the masterfile, cut-off, assignment and overlap checks to rows read from a DTR file. */
export async function validateRows(db: Db, ctx: ValidationContext, rows: readonly ParsedRow[]): Promise<ValidatedRow[]> {
  const { startDate, endDate } = ctx.period;
  // Employee numbers match in any format: "1", "0001" and "00001" are the same employee.
  const numbers = new Set(rows.map((r) => r.employeeNo).filter((n): n is string => Boolean(n)).map(normalizeEmployeeNo));
  const officerNos = (await getSettings(db)).payroll.officerEmployeeNos;
  const employees = (await db.employee.findMany({
    where: { employeeNo: { not: null } },
    select: {
      id: true,
      employeeNo: true,
      lastName: true,
      firstName: true,
      status: true,
      statusEffectiveDate: true,
      group: true,
      assignments: {
        where: { startDate: { lte: toDate(endDate)! }, OR: [{ endDate: null }, { endDate: { gte: toDate(startDate)! } }] },
        select: { detachmentId: true, startDate: true, endDate: true },
      },
    },
  })).filter((e) => numbers.has(normalizeEmployeeNo(e.employeeNo)));
  const byNumber = new Map(employees.map((e) => [normalizeEmployeeNo(e.employeeNo), e]));

  // Rejected entries don't count: a corrected upload replaces them on commit.
  const existing = await db.dtrEntry.findMany({
    where: {
      employeeId: { in: employees.map((e) => e.id) },
      workDate: { gte: toDate(addDays(startDate, -1))!, lte: toDate(addDays(endDate, 1))! },
      status: { not: 'REJECTED' },
    },
    select: { employeeId: true, detachmentId: true, importId: true, workDate: true, timeIn: true, timeOut: true },
  });

  const out: ValidatedRow[] = rows.map((r) => ({ ...r, issues: [...r.issues], employeeId: null }));
  const shifts: ShiftRef[] = existing.flatMap((e) => {
    if (!e.timeIn || !e.timeOut) return [];
    const workDate = isoDate(e.workDate)!;
    return [{ employeeId: e.employeeId, ...absoluteSpan(workDate, e.timeIn, e.timeOut), existing: { importId: e.importId, workDate, timeIn: e.timeIn, timeOut: e.timeOut } }];
  });
  // Cut-off totals already cover the whole cut-off at their detachment: shifts there would be paid twice.
  const totals = new Map(
    existing.filter((e) => !e.timeIn && e.detachmentId === ctx.detachment.id && isoDate(e.workDate) === startDate).map((e) => [e.employeeId, e.importId]),
  );

  for (const row of out) {
    const issue = (field: DtrIssue['field'], message: string, severity: DtrIssue['severity'] = 'error') =>
      row.issues.push({ field, message, severity });

    if (row.workDate && (row.workDate < startDate || row.workDate > endDate)) {
      issue('date', `Date is outside the cut-off (${startDate} to ${endDate})`);
    }
    if (!row.employeeNo) continue;
    const emp = byNumber.get(normalizeEmployeeNo(row.employeeNo));
    if (!emp) {
      issue('employeeNo', `Employee No "${row.employeeNo}" is not in the masterfile`);
      continue;
    }
    row.employeeId = emp.id;
    // Staff not on timekeeping (head office, officers) are paid without DTR: their rows are skipped.
    if (notOnTimekeeping(emp, officerNos)) {
      row.noDtr = `${emp.lastName}, ${emp.firstName}`;
      continue;
    }
    if (totals.has(emp.id)) {
      const importId = totals.get(emp.id);
      issue('employeeNo', `Has Zen Hours totals at ${ctx.detachment.name} for this cut-off${importId ? ` (import #${importId}); discard that import to upload shifts instead` : ''}`);
    }

    const fileName = row.raw.employeeName;
    if (fileName && !letters(fileName).includes(letters(emp.lastName))) {
      issue('employeeName', `Name doesn't match the masterfile (${emp.lastName}, ${emp.firstName})`, 'warning');
    }
    if (!row.workDate) continue;
    const date = toDate(row.workDate)!;
    if (INACTIVE.has(emp.status) && (!emp.statusEffectiveDate || emp.statusEffectiveDate <= date)) {
      issue('employeeNo', `Employee is ${EMPLOYMENT_STATUS_LABELS[emp.status]} in the masterfile`, 'warning');
    }
    const assigned = emp.assignments.some(
      (a) => a.detachmentId === ctx.detachment.id && a.startDate <= date && (!a.endDate || a.endDate >= date),
    );
    if (!assigned && !row.isReliever) issue('employeeNo', `Not assigned to ${ctx.detachment.name} on this date (reliever?)`, 'warning');

    if (row.timeIn && row.timeOut && row.timeIn !== row.timeOut) {
      shifts.push({ employeeId: emp.id, rowNumber: row.rowNumber, ...absoluteSpan(row.workDate, row.timeIn, row.timeOut) });
    }
  }

  const overlaps = findOverlaps(shifts);
  for (const row of out) {
    const other = overlaps.get(row.rowNumber);
    if (!other) continue;
    const message = other.existing
      ? `Overlaps a shift already in the DTR (${other.existing.workDate} ${other.existing.timeIn}–${other.existing.timeOut}` +
        `${other.existing.importId ? `, import #${other.existing.importId}; discard that import to replace it` : ''})`
      : `Overlaps the shift on row ${other.rowNumber}`;
    row.issues.push({ field: 'timeIn', message, severity: 'error' });
  }
  return out;
}

/** IDs this short are more likely row numbers than an employee's number, so aren't matched by number alone. */
const MIN_ID_DIGITS = 3;

/**
 * Adds the masterfile, assignment and double-counting checks to the rows of a Zen Hours sheet.
 * Zen Hours is a third-party system, so its IDs and names are taken in whatever form they come:
 * - a name or ID matched by hand on an earlier upload for the same client (employee_aliases);
 * - the Employee ID, written any way ("a429-001"), or with another prefix but the same number;
 * - the name, in any format (names.ts).
 * When a row has both an ID and a name they must agree, so a block pasted out of line pays no one
 * by mistake. A row that can't be told for sure is an error, and the uploader picks the employee.
 */
export async function validateZenHours(db: Db, ctx: ValidationContext, rows: readonly ParsedRow[]): Promise<ValidatedRow[]> {
  const { startDate, endDate } = ctx.period;
  const officerNos = (await getSettings(db)).payroll.officerEmployeeNos;
  const [employees, aliases, existing] = await Promise.all([
    db.employee.findMany({
      select: {
        id: true,
        employeeNo: true,
        lastName: true,
        firstName: true,
        middleName: true,
        status: true,
        statusEffectiveDate: true,
        group: true,
        assignments: {
          where: { detachmentId: ctx.detachment.id, startDate: { lte: toDate(endDate)! }, OR: [{ endDate: null }, { endDate: { gte: toDate(startDate)! } }] },
          select: { id: true },
        },
      },
    }),
    db.employeeAlias.findMany({ where: { clientId: ctx.detachment.clientId }, select: { kind: true, alias: true, employeeId: true } }),
    db.dtrEntry.findMany({
      where: { detachmentId: ctx.detachment.id, workDate: { gte: toDate(startDate)!, lte: toDate(endDate)! }, status: { not: 'REJECTED' } },
      select: { employeeId: true, importId: true, timeIn: true },
    }),
  ]);
  type Emp = (typeof employees)[number];
  const byId = new Map(employees.map((e) => [e.id, e]));
  const learned = new Map(aliases.map((a) => [`${a.kind}|${a.alias}`, a.employeeId]));
  const recall = (kind: 'NAME' | 'ID', alias: string) => byId.get(learned.get(`${kind}|${alias}`) ?? 0);
  const index = (key: (employeeNo: string) => string) => {
    const map = new Map<string, Emp[]>();
    for (const e of employees) {
      const k = e.employeeNo ? key(e.employeeNo) : '';
      if (k) map.set(k, [...(map.get(k) ?? []), e]);
    }
    return map;
  };
  const byKey = index(idKey);
  const byDigits = index(idDigits);
  const only = (list: Emp[] | undefined) => (list?.length === 1 ? list[0] : undefined);
  const label = (e: Emp) => `${e.lastName}, ${e.firstName}${e.employeeNo ? ` (${e.employeeNo})` : ''}`;
  const inactive = (e: Emp) => INACTIVE.has(e.status) && (!e.statusEffectiveDate || e.statusEffectiveDate <= toDate(startDate)!);
  // Between equally good name matches: a guard assigned to the detachment, then an active one.
  const prefer = (e: Emp) => (e.assignments.length ? 2 : 0) + (inactive(e) ? 0 : 1);

  const out: ValidatedRow[] = rows.map((r) => ({ ...r, issues: [...r.issues], employeeId: null }));
  const rowOf = new Map<number, number>();
  for (const row of out) {
    const issue = (field: DtrIssue['field'], message: string, severity: DtrIssue['severity'] = 'error') =>
      row.issues.push({ field, message, severity });
    const id = row.employeeNo;
    const name = row.raw.employeeName;
    const namedBefore = name ? recall('NAME', nameKey(name)) : undefined;

    let viaId: { emp: Emp; note?: string } | undefined;
    if (id) {
      const digits = idDigits(id);
      const learnedId = recall('ID', idKey(id));
      const exact = only(byKey.get(idKey(id)));
      const sameNumber = digits.length >= MIN_ID_DIGITS ? only(byDigits.get(digits)) : undefined;
      viaId = learnedId
        ? { emp: learnedId }
        : exact
          ? { emp: exact }
          : sameNumber
            ? { emp: sameNumber, note: `Employee ID "${id}" taken as ${sameNumber.employeeNo}, which has the same number` }
            : undefined;
    }

    let emp: Emp;
    if (viaId) {
      // A pasted block of names that no longer lines up with the IDs would pay the wrong guards.
      const agrees = !name || (namedBefore ? namedBefore.id === viaId.emp.id : scoreName(name, viaId.emp) !== null);
      if (!agrees) {
        issue(
          'employeeName',
          namedBefore
            ? `Employee ID "${id}" is ${label(viaId.emp)}, but this name was matched to ${label(namedBefore)} before. Pick the right employee.`
            : `The name doesn't match Employee ID "${id}", which is ${label(viaId.emp)}. Pick the right employee, or correct the name or ID.`,
        );
        continue;
      }
      emp = viaId.emp;
      if (viaId.note) issue('employeeNo', viaId.note, 'warning');
    } else {
      if (id) issue('employeeNo', `Employee ID "${id}" isn't in the masterfile${name ? '; looked for the name instead' : '. Pick the employee.'}`, name ? 'warning' : 'error');
      if (!name) continue;
      if (namedBefore) {
        emp = namedBefore;
      } else {
        const found = matchName(name, employees, prefer);
        if ('candidates' in found) {
          issue(
            'employeeName',
            found.candidates.length
              ? `"${name}" could be ${found.candidates.length} employees: ${found.candidates.slice(0, 3).map(label).join('; ')}. Pick the right one.`
              : `No employee found for "${name}". Pick the employee, or add their Employee ID.`,
          );
          continue;
        }
        emp = found.employee;
        if (found.score.partial) issue('employeeName', `Found by part of the name (${found.score.partial}): taken as ${label(emp)}. Check it's the right guard.`, 'warning');
      }
    }
    row.employeeNo = emp.employeeNo;
    const employeeId = emp.id;
    row.employeeId = employeeId;
    // Staff not on timekeeping (head office, officers) are paid without DTR: their rows are skipped.
    if (notOnTimekeeping(emp, officerNos)) {
      row.noDtr = `${emp.lastName}, ${emp.firstName}`;
      continue;
    }

    const earlier = rowOf.get(emp.id);
    if (earlier !== undefined) issue('employeeNo', `Same guard as row ${earlier}. Put their hours on one row.`);
    else rowOf.set(emp.id, row.rowNumber);
    if (INACTIVE.has(emp.status) && (!emp.statusEffectiveDate || emp.statusEffectiveDate <= toDate(startDate)!)) {
      issue('employeeNo', `Employee is ${EMPLOYMENT_STATUS_LABELS[emp.status]} in the masterfile`, 'warning');
    }
    if (!emp.assignments.length) issue('employeeNo', `Not assigned to ${ctx.detachment.name} during this cut-off (reliever?)`, 'warning');

    const other = existing.find((e) => e.employeeId === employeeId);
    if (other) {
      const from = other.importId ? ` (import #${other.importId})` : '';
      issue(
        'employeeNo',
        other.timeIn
          ? `Already has shifts at ${ctx.detachment.name} in this cut-off${from}. Discard them to use cut-off totals instead.`
          : `Already has cut-off totals at ${ctx.detachment.name}${from}. Discard that import to replace them.`,
      );
    }
  }
  return out;
}

/**
 * A Zen Hours row's hours by day type. Each becomes a DTR entry, as an entry has one day type.
 * A guard's rest day is a regular day, so rest-day columns are added into the work-day ones.
 */
export function totalsByDayType(raw: DtrRawRow): Array<{ dayType: DayType; hours: Partial<Record<HourCategory, Dec>> }> {
  const entered: Partial<Record<HourCategory, Dec>> = {};
  for (const category of HourCategory.options) {
    const hours = raw[category];
    if (hours && Number(hours)) entered[category] = dec(hours);
  }
  const groups = new Map<DayType, Partial<Record<HourCategory, Dec>>>();
  for (const [category, hours] of Object.entries(withoutRestDays(entered)) as Array<[HourCategory, Dec]>) {
    const { dayType } = HOUR_CATEGORY_INFO[category];
    groups.set(dayType, { ...groups.get(dayType), [category]: hours });
  }
  return [...groups].map(([dayType, hours]) => ({ dayType, hours }));
}

export const hasErrors = (issues: readonly DtrIssue[]) => issues.some((i) => i.severity === 'error');

/** Holiday type per date at a detachment: national ones and its own local ones. A regular holiday wins over a special one. */
export async function loadHolidays(db: Db, detachmentId: number, startDate: string, endDate: string): Promise<Map<string, 'REGULAR' | 'SPECIAL'>> {
  const holidays = await db.holiday.findMany({
    where: { date: { gte: toDate(startDate)!, lte: toDate(endDate)! }, OR: [{ detachments: { none: {} } }, { detachments: { some: { detachmentId } } }] },
    select: { date: true, type: true },
  });
  const map = new Map<string, 'REGULAR' | 'SPECIAL'>();
  for (const h of holidays) {
    const d = isoDate(h.date)!;
    if (map.get(d) !== 'REGULAR') map.set(d, h.type);
  }
  return map;
}

export interface ShiftRow {
  workDate: string;
  timeIn: string;
  timeOut: string;
  scheduledIn: string | null;
  scheduledOut: string | null;
  isRestDay: boolean;
  /** Minutes paid at the regular rate before overtime; null applies the 8-hour rule. */
  regularMinutes: number | null;
  /** Unpaid break left out of the hours; none when left out. */
  breakMinutes?: number;
}

export interface EntryHours {
  dayType: DayType;
  lateMinutes: number;
  undertimeMinutes: number;
  hours: Partial<Record<HourCategory, Dec>>;
}

/** Day type and hour breakdown of one shift (the payroll engine does the split). */
export function entryHours(row: ShiftRow, holidays: ReadonlyMap<string, 'REGULAR' | 'SPECIAL'>): EntryHours {
  // A guard's rest day is paid as a regular day: isRestDay is kept as uploaded but doesn't change the day type.
  const dayType = dayTypeFor(holidays.get(row.workDate) ?? null);
  const { start, end } = shiftSpan(row.timeIn, row.timeOut);
  const b = breakdownShift({
    start,
    end,
    dayType,
    scheduledStart: row.scheduledIn ? parseClock(row.scheduledIn) : null,
    scheduledEnd: row.scheduledOut ? parseClock(row.scheduledOut) : null,
    regularMinutes: row.regularMinutes ?? undefined,
    breakMinutes: row.breakMinutes,
  });
  return { dayType, lateMinutes: b.lateMinutes, undertimeMinutes: b.undertimeMinutes, hours: b.hours };
}

/**
 * Whether a shift is the detachment's Day or Night shift, by when it starts: from the night shift
 * start until the next day shift start is Night. (A DTR Summary places its shifts at these starts.)
 */
export function shiftOf(timeIn: string, detachment: { dayShiftStart: string; nightShiftStart: string }): 'DAY' | 'NIGHT' {
  const t = parseClock(timeIn);
  const day = parseClock(detachment.dayShiftStart);
  const night = parseClock(detachment.nightShiftStart);
  const isNight = night > day ? t >= night || t < day : t >= night && t < day;
  return isNight ? 'NIGHT' : 'DAY';
}

/**
 * The parts of a staged row that commit needs. Scheduled times, the rest day and a DTR Summary's
 * RG hours live in the normalized raw cells. A row scheduled on a shift with a break in Settings
 * (shiftBreaks) has that break.
 */
export function shiftFromStaging(
  s: { workDate: Date | null; timeIn: string | null; timeOut: string | null; raw: Prisma.JsonValue },
  breaks: ReadonlyMap<string, number>,
): ShiftRow {
  const raw = (s.raw ?? {}) as DtrRawRow;
  return {
    workDate: isoDate(s.workDate)!,
    timeIn: s.timeIn!,
    timeOut: s.timeOut!,
    scheduledIn: raw.scheduledIn ?? null,
    scheduledOut: raw.scheduledOut ?? null,
    isRestDay: raw.restDay === 'Y',
    regularMinutes: isSummaryRow(raw) ? Math.round(Number(raw.regularHours ?? 0) * 60) : null,
    breakMinutes: raw.scheduledIn && raw.scheduledOut ? (breaks.get(`${raw.scheduledIn}-${raw.scheduledOut}`) ?? 0) : 0,
  };
}
