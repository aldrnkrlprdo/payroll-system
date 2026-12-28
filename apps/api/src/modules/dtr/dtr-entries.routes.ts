import { ApprovalStatus, DecisionInput, DtrEntryInput, isOfficer, leaveDaysInRange, leaveRowCode, scopeHas, shiftChoice, TimesheetInput, type DtrScope, type HourCategory, type LeaveCodeSetting, type ShiftSetting } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { requireAuth, requirePermission } from '../../core/auth/index.js';
import { assertDetachments, requireDtr, scopeOf, withinScope } from './dtr.scope.js';
import { isoDate } from '../../shared/format.js';
import { badRequest, conflict, HttpError, idParam, notFound } from '../../core/http/index.js';
import { assertNotOwnEntries, isOwnEntry, type Decider } from '../../shared/own-entry.js';
import { assertPeriodOpen } from '../../shared/period-status.js';
import { getSettings } from '../../shared/settings.js';
import { leaveIsPaid } from '../attendance/leave.rules.js';
import { fullName } from '../employees/employees.domain.js';
import { absoluteSpan, entryHours, loadHolidays, shiftOf } from './dtr.validation.js';
import { recalculateEntries } from './dtr.recalculate.js';

// Review and approval of committed DTR entries. Only approved entries go to payroll and billing.

const Id = z.coerce.number().int().positive();
/** detachmentIds: comma-separated; none for every detachment. */
const EntryQuery = z.object({
  periodId: Id,
  detachmentIds: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((x) => Id.parse(x)) : undefined)),
  employeeId: Id.optional(),
  status: ApprovalStatus.optional(),
});

/**
 * The employee's leave in a cut-off, a cell per leave code row and day, in hours. Rejected leave
 * shows (with the reason) only where nothing else of its code is on the day, to correct and resubmit.
 * Leave filed on the timesheet is one day each and editable there while pending; leave filed in
 * Attendance over several days shows on each of its days, prorated, and is changed there. Leave filed
 * in days shows as its days times the hours of a day.
 */
async function timesheetLeave(
  db: Prisma.TransactionClient,
  employeeId: number,
  from: string,
  to: string,
  codes: readonly LeaveCodeSetting[],
  hoursPerDay: number,
) {
  const records = await db.leaveRecord.findMany({
    where: { employeeId, startDate: { lte: new Date(`${to}T00:00:00Z`) }, endDate: { gte: new Date(`${from}T00:00:00Z`) } },
    orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
  });
  // A day of a code with leave that isn't rejected hides its rejected leave: it was resubmitted.
  const live = new Set(records.filter((r) => r.status !== 'REJECTED').map((r) => `${leaveRowCode(r, codes)}|${isoDate(r.startDate)}`));
  const cells = records.flatMap((r) => {
    const start = isoDate(r.startDate)!;
    const end = isoDate(r.endDate)!;
    const code = leaveRowCode(r, codes);
    const single = start === end;
    const days: string[] = [];
    for (let t = Date.parse(`${start < from ? from : start}T00:00:00Z`); t <= Date.parse(`${end > to ? to : end}T00:00:00Z`); t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
    return days.map((date) => ({
      id: r.id,
      code,
      date,
      hours: (single && r.hours !== null
        ? Number(r.hours)
        : Math.round((single ? Number(r.days) : leaveDaysInRange({ startDate: start, endDate: end, days: Number(r.days) }, date, date)) * hoursPerDay * 100) / 100
      ).toString(),
      status: r.status,
      draft: r.draft,
      /** The reviewer's reason, on rejected leave. */
      remarks: r.status === 'REJECTED' ? r.remarks : null,
      // Only pending or rejected leave of a single day can change on the timesheet.
      editable: single && r.status !== 'APPROVED',
      note: single ? null : `Filed for ${start} to ${end} (${Number(r.days)} days)`,
    }));
  });
  return cells.filter((c) => c.status !== 'REJECTED' || !live.has(`${c.code}|${c.date}`));
}

/**
 * The shifts the Timesheet offers for a day: those in Settings → Shifts keyed by their number,
 * or the detachment's Day and Night shifts when Settings lists none.
 */
function shiftChoices(shifts: readonly ShiftSetting[]) {
  return shifts.length
    ? shifts.map((s, i) => ({ key: String(i + 1), code: s.code || String(i + 1), label: shiftChoice(s) }))
    : [
        { key: 'DAY', code: 'D', label: 'Day' },
        { key: 'NIGHT', code: 'N', label: 'Night' },
      ];
}

/** The employee the signed-in account belongs to: DTR Entry only enters their own DTR. */
function ownEmployee(req: FastifyRequest): number {
  const id = req.user!.employeeId;
  if (!id) throw new HttpError(403, 'Your account is not linked to an employee. Ask an admin to link it on the Users page.');
  return id;
}

const hoursOfDecimals = (rows: Array<{ hours: { toString(): string } }>) => rows.reduce((n, h) => n + Number(h.hours.toString()), 0);
const PeriodBody = z.object({ periodId: z.number().int().positive() });
const DAY_MS = 86_400_000;

const entryInclude = {
  import: { select: { uploadedBy: true } },
  employee: { select: { id: true, employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true, position: { select: { name: true } } } },
  detachment: { select: { id: true, name: true, buCode: true, zenHours: true, dayShiftStart: true, nightShiftStart: true } },
  hours: true,
} satisfies Prisma.DtrEntryInclude;

/**
 * The employees DTR review lists under the picked detachments: those whose primary detachment in the
 * cut-off (their latest assignment during it) is one of them, with every shift they have at any of
 * their posts. An employee with no assignment, or one whose primary detachment the user doesn't
 * review, is listed where their shifts are instead, so nothing the user reviews goes missing.
 */
async function employeesUnder(periodId: number, picked: readonly number[], scope: DtrScope): Promise<number[]> {
  if (!picked.length) return [];
  const period = await prisma.payrollPeriod.findUnique({ where: { id: periodId }, select: { startDate: true, endDate: true } });
  if (!period) return [];
  const inScope = withinScope(scope);
  const worked = await prisma.dtrEntry.groupBy({
    by: ['employeeId', 'detachmentId'],
    where: { periodId, draft: false, ...(inScope ? { detachmentId: { in: inScope } } : {}) },
  });
  const employeeIds = [...new Set(worked.map((w) => w.employeeId))];
  const assignments = await prisma.employeeAssignment.findMany({
    where: { employeeId: { in: employeeIds }, startDate: { lte: period.endDate }, OR: [{ endDate: null }, { endDate: { gte: period.startDate } }] },
    orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
    select: { employeeId: true, detachmentId: true },
  });
  const primary = new Map<number, number>();
  for (const a of assignments) if (!primary.has(a.employeeId)) primary.set(a.employeeId, a.detachmentId);
  return employeeIds.filter((id) => {
    const home = primary.get(id);
    if (home !== undefined && scopeHas(scope, home)) return picked.includes(home);
    return worked.some((w) => w.employeeId === id && picked.includes(w.detachmentId));
  });
}

/** Entries of a period as DTR review and the Timesheet show them, with a count per status for the same filter (ignoring the status filter). */
async function entriesView(q: z.output<typeof EntryQuery> & { employeeIds?: readonly number[] }, user: Decider, includeDrafts = false) {
  const base: Prisma.DtrEntryWhereInput = {
    periodId: q.periodId,
    employeeId: q.employeeIds ? { in: q.employeeIds.filter((id) => !q.employeeId || id === q.employeeId) } : q.employeeId,
    // Drafts are the employee's own until submitted for approval.
    ...(includeDrafts ? {} : { draft: false }),
    ...(q.detachmentIds ? { detachmentId: { in: q.detachmentIds } } : {}),
  };
  const [entries, counts] = await Promise.all([
    prisma.dtrEntry.findMany({
      where: { ...base, status: q.status },
      include: entryInclude,
      orderBy: [{ employee: { lastName: 'asc' } }, { employee: { firstName: 'asc' } }, { workDate: 'asc' }, { timeIn: 'asc' }],
    }),
    prisma.dtrEntry.groupBy({ by: ['status'], where: base, _count: true }),
  ]);
  const deciders = await prisma.user.findMany({
    where: { id: { in: [...new Set(entries.map((e) => e.approvedBy).filter((v): v is number => v !== null))] } },
    select: { id: true, fullName: true },
  });
  const deciderName = new Map(deciders.map((u) => [u.id, u.fullName]));
  // A shift's code is its code in the Settings list, else its place there; an entry is matched to it by start time.
  const { shifts } = await getSettings(prisma);
  const shiftCode = new Map<string, string>();
  const shiftKey = new Map<string, string>();
  shifts.forEach((s, i) => {
    if (!shiftCode.has(s.start)) shiftCode.set(s.start, s.code || String(i + 1));
    if (!shiftKey.has(s.start)) shiftKey.set(s.start, String(i + 1));
  });
  // The cut-off's holidays, to mark on the timesheet: national ones, and local ones with the detachments observing them.
  const period = await prisma.payrollPeriod.findUnique({ where: { id: q.periodId }, select: { startDate: true, endDate: true } });
  const holidays = period
    ? await prisma.holiday.findMany({
        where: { date: { gte: period.startDate, lte: period.endDate } },
        select: { date: true, name: true, type: true, detachments: { select: { detachmentId: true } } },
        orderBy: { date: 'asc' },
      })
    : [];
  return {
    summary: Object.fromEntries(ApprovalStatus.options.map((s) => [s, counts.find((c) => c.status === s)?._count ?? 0])),
    shiftsListed: shiftCode.size > 0,
    shiftChoices: shiftChoices(shifts),
    holidays: holidays.map((h) => ({ date: isoDate(h.date)!, name: h.name, type: h.type, detachmentIds: h.detachments.map((d) => d.detachmentId) })),
    entries: entries.map((e) => ({
      id: e.id,
      employeeId: e.employeeId,
      employeeNo: e.employee.employeeNo,
      employeeName: fullName(e.employee),
      position: e.employee.position.name,
      detachment: { id: e.detachment.id, name: e.detachment.name, buCode: e.detachment.buCode, zenHours: e.detachment.zenHours },
      workDate: isoDate(e.workDate),
      shift: e.timeIn ? shiftOf(e.timeIn, e.detachment) : null,
      shiftCode: e.timeIn ? shiftCode.get(e.timeIn) ?? null : null,
      /** The shift choice the Timesheet editor shows for it. */
      shiftKey: e.timeIn ? (shifts.length ? (shiftKey.get(e.timeIn) ?? null) : shiftOf(e.timeIn, e.detachment)) : null,
      timeIn: e.timeIn,
      timeOut: e.timeOut,
      scheduledIn: e.scheduledIn,
      scheduledOut: e.scheduledOut,
      isRestDay: e.isRestDay,
      regularHours: e.regularMinutes === null ? null : (e.regularMinutes / 60).toFixed(2),
      breakMinutes: e.breakMinutes,
      dayType: e.dayType,
      lateMinutes: e.lateMinutes,
      undertimeMinutes: e.undertimeMinutes,
      hours: Object.fromEntries(e.hours.map((h) => [h.category, h.hours.toFixed(2)])) as Partial<Record<HourCategory, string>>,
      status: e.status,
      draft: e.draft,
      remarks: e.remarks,
      importId: e.importId,
      /** The viewer's own data entry, which they can't approve. */
      own: isOwnEntry(e, user),
      decidedBy: e.approvedBy ? (deciderName.get(e.approvedBy) ?? null) : null,
      decidedAt: e.approvedAt,
    })),
  };
}

export const dtrEntryRoutes: FastifyPluginAsync = async (app) => {
  // DTR Review: Admin and Approver review every detachment (less any they upload DTR for); Time &
  // Expense and Billing users only those listing them as approver. Unassigned ones stay closed.
  const canView = requireDtr('review');

  /** Entries of a period, with a count per status for the same filter (ignoring the status filter). */
  app.get('/dtr/entries', { preHandler: canView }, async (req) => {
    const q = EntryQuery.parse(req.query);
    const scope = await scopeOf(req, 'review');
    // Every entry the user reviews; picking detachments narrows the employees, not their entries.
    const inScope = withinScope(scope);
    if (!q.detachmentIds?.length) return entriesView({ ...q, detachmentIds: inScope }, req.user!);
    const employeeIds = await employeesUnder(q.periodId, withinScope(scope, q.detachmentIds) ?? [], scope);
    return entriesView({ ...q, detachmentIds: inScope, employeeIds }, req.user!);
  });

  /**
   * The signed-in employee's own entries in a period, for DTR Entry, with the detachments they are
   * assigned to during it, which the timesheet lists before anything is entered.
   */
  app.get('/dtr/timesheet', { preHandler: requireAuth }, async (req) => {
    const { periodId } = z.object({ periodId: Id }).parse(req.query);
    const employeeId = ownEmployee(req);
    const period = await prisma.payrollPeriod.findUnique({ where: { id: periodId } });
    if (!period) throw notFound('Period');
    const self = await prisma.employee.findUnique({ where: { id: employeeId }, select: { group: true, employeeNo: true, status: true } });
    // Officers have no DTR; head office staff enter theirs (and file leave) like everyone else.
    if (self && isOfficer(self, (await getSettings(prisma)).payroll.officerEmployeeNos)) {
      throw new HttpError(403, 'You are an executive: payroll pays you fixed days every cut-off, so you have no DTR to enter.');
    }
    const assignments = await prisma.employeeAssignment.findMany({
      where: { employeeId, startDate: { lte: period.endDate }, OR: [{ endDate: null }, { endDate: { gte: period.startDate } }], detachment: { zenHours: false } },
      orderBy: { startDate: 'desc' },
      select: { detachment: { select: { id: true, name: true, buCode: true, dayShiftStart: true } } },
    });
    // The shift the timesheet starts each day on: the Day shift of the detachment they're assigned to,
    // as the shift in Settings starting then (or Day when Settings lists none).
    const { shifts, leaveCodes, payroll } = await getSettings(prisma);
    const post = assignments[0]?.detachment;
    const at = post ? shifts.findIndex((s) => s.start === post.dayShiftStart) : -1;
    const defaultShift = !post ? null : !shifts.length ? 'DAY' : at >= 0 ? String(at + 1) : null;
    return {
      ...(await entriesView({ periodId, employeeId, detachmentIds: undefined }, req.user!, true)),
      assignedDetachments: [...new Map(assignments.map(({ detachment: { dayShiftStart, ...d } }) => [d.id, d])).values()],
      defaultShift,
      leaveCodes,
      // A day of leave: leave cells take up to this many hours.
      hoursPerDay: payroll.hoursPerDay,
      leave: await timesheetLeave(prisma, employeeId, isoDate(period.startDate)!, isoDate(period.endDate)!, leaveCodes, payroll.hoursPerDay),
    };
  });

  /**
   * Saves the signed-in employee's own Timesheet for a cut-off: a shift per branch and day with hours, starting
   * at the day's shift. A cell whose hours and shift are unchanged keeps its entry and its approval;
   * a changed one replaces its entries with a pending one, and a cleared one removes them. A rejected
   * day is resubmitted as pending when saved (corrected or not). Approved entries must go back to
   * pending before their cell can change. Cut-off totals are left alone.
   */
  app.put('/dtr/timesheet', { preHandler: requireAuth }, async (req) => {
    const input = { ...TimesheetInput.parse(req.body), employeeId: ownEmployee(req) };
    return prisma.$transaction(async (tx) => {
      await assertPeriodOpen(tx, input.periodId);
      const period = await tx.payrollPeriod.findUniqueOrThrow({ where: { id: input.periodId } });
      const from = isoDate(period.startDate)!;
      const to = isoDate(period.endDate)!;
      const self = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { group: true, employeeNo: true, status: true } });
      if (!self) throw notFound('Employee');
      const { shifts, leaveCodes, payroll: payrollSettings } = await getSettings(tx);
      if (isOfficer(self, payrollSettings.officerEmployeeNos)) throw new HttpError(403, 'You are an executive: payroll pays you fixed days every cut-off, so you have no DTR to enter.');
      const choices = new Set(shiftChoices(shifts).map((c) => c.key));
      const detachments = new Map(
        (await tx.detachment.findMany({ where: { id: { in: [...new Set(input.cells.map((c) => c.detachmentId))] } } })).map((d) => [d.id, d]),
      );

      const cells = new Map<string, { detachmentId: number; date: string; minutes: number }>();
      input.cells.forEach((c, i) => {
        if (c.date < from || c.date > to) throw badRequest('Outside the cut-off', [{ path: `cells.${i}.date`, message: 'Outside the cut-off' }]);
        if (!detachments.has(c.detachmentId)) throw notFound('Detachment');
        if (detachments.get(c.detachmentId)!.zenHours) throw badRequest(`${detachments.get(c.detachmentId)!.name} takes Zen Hours, not shifts`);
        const minutes = Math.round(Number(c.hours) * 60);
        if (minutes > 0) cells.set(`${c.detachmentId}|${c.date}`, { detachmentId: c.detachmentId, date: c.date, minutes });
      });
      for (const [date, key] of Object.entries(input.shifts)) {
        if (!choices.has(key)) throw badRequest('Not a shift', [{ path: `shifts.${date}`, message: 'Not a shift' }]);
      }

      // The shift a cell is worked on: its start, its end when known, and its unpaid break.
      const shiftAt = (detachmentId: number, date: string) => {
        const key = input.shifts[date]!;
        const d = detachments.get(detachmentId)!;
        if (key === 'DAY' || key === 'NIGHT') return { start: key === 'DAY' ? d.dayShiftStart : d.nightShiftStart, end: null, breakMinutes: 0 };
        const s = shifts[Number(key) - 1]!;
        return { start: s.start, end: s.end, breakMinutes: s.breakMinutes };
      };

      const existing = await tx.dtrEntry.findMany({
        where: { periodId: input.periodId, employeeId: input.employeeId, timeIn: { not: null } },
        include: { hours: true, detachment: { select: { name: true } } },
      });
      const byCell = new Map<string, typeof existing>();
      for (const e of existing) {
        const key = `${e.detachmentId}|${isoDate(e.workDate)}`;
        byCell.set(key, [...(byCell.get(key) ?? []), e]);
      }

      const removed: number[] = [];
      const added: Array<{ detachmentId: number; date: string; minutes: number; shift: ReturnType<typeof shiftAt> }> = [];
      for (const key of new Set([...byCell.keys(), ...cells.keys()])) {
        const before = byCell.get(key) ?? [];
        const cell = cells.get(key);
        const shift = cell ? shiftAt(cell.detachmentId, cell.date) : null;
        const counted = before.filter((e) => e.status !== 'REJECTED');
        const rejected = before.length - counted.length;
        const beforeMinutes = Math.round(counted.reduce((n, e) => n + hoursOfDecimals(e.hours), 0) * 60);
        // A day with only rejected shifts is sent for review again when saved with hours, and removed when cleared.
        const unchanged = cell ? counted.length > 0 && beforeMinutes === cell.minutes && counted.every((e) => e.timeIn === shift!.start) : counted.length === 0 && rejected === 0;
        if (unchanged) continue;
        const approved = before.find((e) => e.status === 'APPROVED');
        if (approved) {
          throw conflict(`The shift on ${isoDate(approved.workDate)} at ${approved.detachment.name} is approved. Return it to pending before changing it.`);
        }
        removed.push(...before.map((e) => e.id));
        if (cell) added.push({ ...cell, shift: shift! });
      }

      // The new shifts must not overlap each other or the shifts kept.
      const kept = existing.filter((e) => !removed.includes(e.id));
      const spans = [
        ...kept.map((e) => ({ ...absoluteSpan(isoDate(e.workDate)!, e.timeIn!, e.timeOut!), date: isoDate(e.workDate)! })),
      ];
      // Removed before the new ones are added: a replaced shift can keep its start time (unique per employee and day).
      if (removed.length) await tx.dtrEntry.deleteMany({ where: { id: { in: removed } } });
      const created: number[] = [];
      for (const a of added) {
        // Only a day with RG hours has a break (see breakdownShift), and hours past 8 are overtime.
        const regularMinutes = Math.min(a.minutes, 480);
        const breakMinutes = a.shift.end ? a.shift.breakMinutes : 0;
        const startMin = Number(a.shift.start.slice(0, 2)) * 60 + Number(a.shift.start.slice(3, 5));
        const endMin = (startMin + a.minutes + breakMinutes) % 1440;
        const timeOut = `${String(Math.floor(endMin / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`;
        if (a.minutes + breakMinutes > 1440) throw badRequest(`More than 24 hours on ${a.date}`);
        const span = absoluteSpan(a.date, a.shift.start, timeOut);
        const clash = spans.find((s) => s.start < span.end && span.start < s.end);
        if (clash) throw conflict(`The shift on ${a.date} overlaps the guard's shift on ${clash.date}. Enter one shift's hours per day.`);
        spans.push({ ...span, date: a.date });

        const row = { workDate: a.date, timeIn: a.shift.start, timeOut, scheduledIn: a.shift.end ? a.shift.start : null, scheduledOut: a.shift.end, isRestDay: false, regularMinutes, breakMinutes };
        const calc = entryHours(row, await loadHolidays(tx, a.detachmentId, a.date, a.date));
        const entry = await tx.dtrEntry.create({
          data: {
            periodId: input.periodId,
            employeeId: input.employeeId,
            detachmentId: a.detachmentId,
            workDate: new Date(`${a.date}T00:00:00Z`),
            timeIn: row.timeIn,
            timeOut: row.timeOut,
            scheduledIn: row.scheduledIn,
            scheduledOut: row.scheduledOut,
            regularMinutes,
            breakMinutes,
            dayType: calc.dayType,
            lateMinutes: calc.lateMinutes,
            undertimeMinutes: calc.undertimeMinutes,
            remarks: 'Entered on the Timesheet',
            draft: true,
            hours: { create: Object.entries(calc.hours).map(([category, h]) => ({ category: category as HourCategory, hours: h.toFixed(2) })) },
          },
        });
        created.push(entry.id);
      }
      await audit(tx, req, {
        action: 'dtrEntry.timesheet',
        entity: 'dtr_entry',
        after: { periodId: input.periodId, employeeId: input.employeeId, removed, created },
      });

      // Leave per code and day, in hours: an unchanged cell keeps its leave, a changed one replaces its
      // pending leave with a new one, and a cleared one removes it. Its days are the hours over the
      // hours of a day, which payroll pays and counts as before. Approved leave, and leave filed in
      // Attendance over several days, can't change here.
      const { hoursPerDay } = payrollSettings;
      const codes = new Map(leaveCodes.map((c) => [c.code, c]));
      const leaveCells = new Map<string, { code: string; date: string; hours: number }>();
      input.leave.forEach((l, i) => {
        if (l.date < from || l.date > to) throw badRequest('Outside the cut-off', [{ path: `leave.${i}.date`, message: 'Outside the cut-off' }]);
        if (!codes.has(l.code.toUpperCase())) throw badRequest(`${l.code} is not a leave code in Settings`);
        if (Number(l.hours) > hoursPerDay) {
          throw badRequest(`Leave is up to ${hoursPerDay} hours a day`, [{ path: `leave.${i}.hours`, message: `Up to ${hoursPerDay} hours, a day of leave` }]);
        }
        leaveCells.set(`${l.code.toUpperCase()}|${l.date}`, { code: l.code.toUpperCase(), date: l.date, hours: Number(l.hours) });
      });
      const leaveNow = await timesheetLeave(tx, input.employeeId, from, to, leaveCodes, hoursPerDay);
      const leaveByCell = new Map<string, typeof leaveNow>();
      for (const l of leaveNow) leaveByCell.set(`${l.code}|${l.date}`, [...(leaveByCell.get(`${l.code}|${l.date}`) ?? []), l]);
      const leaveRemoved: number[] = [];
      const leaveCreated: number[] = [];
      for (const key of new Set([...leaveByCell.keys(), ...leaveCells.keys()])) {
        const before = leaveByCell.get(key) ?? [];
        const cell = leaveCells.get(key);
        // A day with only rejected leave is sent for review again when saved with hours, and removed when cleared.
        const counted = before.filter((l) => l.status !== 'REJECTED');
        const rejectedOnly = before.length > 0 && counted.length === 0;
        const beforeHours = Math.round(counted.reduce((n, l) => n + Number(l.hours), 0) * 100);
        if (!rejectedOnly && beforeHours === Math.round((cell?.hours ?? 0) * 100)) continue;
        const fixed = before.find((l) => !l.editable);
        if (fixed) {
          throw conflict(
            fixed.status === 'APPROVED' && !fixed.note
              ? `The ${fixed.code} leave on ${fixed.date} is approved. Return it to pending before changing it.`
              : `The ${fixed.code} leave on ${fixed.date} was ${fixed.note?.toLowerCase() ?? 'filed over several days'}, so it can't change on the Timesheet.`,
          );
        }
        leaveRemoved.push(...before.map((l) => l.id));
        if (cell) {
          const { type } = codes.get(cell.code)!;
          const row = await tx.leaveRecord.create({
            data: {
              employeeId: input.employeeId,
              type,
              code: cell.code,
              startDate: new Date(`${cell.date}T00:00:00Z`),
              endDate: new Date(`${cell.date}T00:00:00Z`),
              hours: cell.hours.toFixed(2),
              days: (cell.hours / hoursPerDay).toFixed(4),
              isPaid: await leaveIsPaid(tx, { employeeId: input.employeeId, type }),
              remarks: 'Filed on the Timesheet',
              draft: true,
            },
          });
          leaveCreated.push(row.id);
        }
      }
      if (leaveRemoved.length) await tx.leaveRecord.deleteMany({ where: { id: { in: leaveRemoved }, status: { in: ['PENDING', 'REJECTED'] } } });
      if (leaveRemoved.length || leaveCreated.length) {
        await audit(tx, req, { action: 'leave.timesheet', entity: 'leave_record', after: { periodId: input.periodId, employeeId: input.employeeId, removed: leaveRemoved, created: leaveCreated } });
      }
      // Submitting sends every draft of the cut-off (shifts and leave) for approval.
      let submitted = 0;
      if (input.submit) {
        submitted += (await tx.dtrEntry.updateMany({ where: { periodId: input.periodId, employeeId: input.employeeId, draft: true }, data: { draft: false } })).count;
        submitted += (
          await tx.leaveRecord.updateMany({
            where: { employeeId: input.employeeId, draft: true, startDate: { gte: period.startDate, lte: period.endDate } },
            data: { draft: false },
          })
        ).count;
        await audit(tx, req, { action: 'dtrEntry.submit', entity: 'dtr_entry', after: { periodId: input.periodId, employeeId: input.employeeId, submitted } });
      }
      return { removed: removed.length, created: created.length, leaveRemoved: leaveRemoved.length, leaveCreated: leaveCreated.length, submitted };
    });
  });

  /** Per detachment: entries by status, so the approver sees what is left to review. */
  app.get('/dtr/summary', { preHandler: canView }, async (req) => {
    const { periodId } = z.object({ periodId: Id }).parse(req.query);
    const scope = withinScope(await scopeOf(req, 'review'));
    const groups = await prisma.dtrEntry.groupBy({
      by: ['detachmentId', 'status'],
      where: { periodId, draft: false, ...(scope ? { detachmentId: { in: scope } } : {}) },
      _count: true,
    });
    // Also the primary detachments of the employees with entries, which DTR review lists them under
    // even when all their shifts were at another post.
    const period = await prisma.payrollPeriod.findUnique({ where: { id: periodId }, select: { startDate: true, endDate: true } });
    const workers = await prisma.dtrEntry.findMany({ where: { periodId, draft: false, ...(scope ? { detachmentId: { in: scope } } : {}) }, distinct: ['employeeId'], select: { employeeId: true } });
    const homes = period
      ? await prisma.employeeAssignment.findMany({
          where: { employeeId: { in: workers.map((w) => w.employeeId) }, startDate: { lte: period.endDate }, OR: [{ endDate: null }, { endDate: { gte: period.startDate } }] },
          distinct: ['detachmentId'],
          select: { detachmentId: true },
        })
      : [];
    const fullScope = await scopeOf(req, 'review');
    const listed = new Set([...groups.map((g) => g.detachmentId), ...homes.map((h) => h.detachmentId).filter((id) => scopeHas(fullScope, id))]);
    const detachments = await prisma.detachment.findMany({
      where: { id: { in: [...listed] } },
      select: { id: true, name: true, client: { select: { code: true } }, primaryApproverId: true, secondaryApprovers: { select: { userId: true } } },
      orderBy: { name: 'asc' },
    });
    const me = req.user!.id;
    return detachments.map((d) => {
      const count = (s: ApprovalStatus) => groups.find((g) => g.detachmentId === d.id && g.status === s)?._count ?? 0;
      // Whether the user is this detachment's approver, so DTR review can open on their detachment.
      const approver = d.primaryApproverId === me ? 'PRIMARY' : d.secondaryApprovers.some((a) => a.userId === me) ? 'SECONDARY' : null;
      return { detachmentId: d.id, name: d.name, client: d.client.code, pending: count('PENDING'), approved: count('APPROVED'), rejected: count('REJECTED'), approver };
    });
  });

  /** Approves or rejects entries, or returns them to pending. Rejected entries stay out of payroll and billing. */
  app.post('/dtr/entries/decide', { preHandler: canView }, async (req) => {
    const input = DecisionInput.parse(req.body);
    if (input.decision === 'REJECTED' && !input.remarks) throw badRequest('Give a reason for rejecting');
    return prisma.$transaction(async (tx) => {
      const rows = await tx.dtrEntry.findMany({ where: { id: { in: input.ids } }, select: { periodId: true, employeeId: true, detachmentId: true, import: { select: { uploadedBy: true } } } });
      await assertDetachments(req, 'review', new Set(rows.map((r) => r.detachmentId)));
      assertNotOwnEntries(rows, req.user!, 'shifts');
      for (const periodId of new Set(rows.map((r) => r.periodId))) await assertPeriodOpen(tx, periodId);
      const decided = input.decision !== 'PENDING';
      const result = await tx.dtrEntry.updateMany({
        // Drafts aren't submitted for approval yet.
        where: { id: { in: input.ids }, draft: false },
        data: {
          status: input.decision,
          approvedBy: decided ? req.user!.id : null,
          approvedAt: decided ? new Date() : null,
          ...(input.remarks !== undefined ? { remarks: input.remarks || null } : {}),
        },
      });
      await audit(tx, req, {
        action: `dtrEntry.${input.decision.toLowerCase()}`,
        entity: 'dtr_entry',
        after: { ids: input.ids, decision: input.decision, remarks: input.remarks },
      });
      return { updated: result.count };
    });
  });

  /**
   * Corrects a pending entry's times, RG hours or rest day, and recomputes its hours. Decided
   * entries go back to pending first, so a change is always reviewed again.
   */
  app.put('/dtr/entries/:id', { preHandler: requireDtr('upload') }, async (req) => {
    const id = idParam(req.params);
    const input = DtrEntryInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await tx.dtrEntry.findUnique({ where: { id }, include: { hours: true } });
      if (!before) throw notFound('DTR entry');
      await assertDetachments(req, 'upload', [before.detachmentId]);
      if (!before.timeIn) throw conflict('Cut-off totals have no times to correct. Discard their Zen Hours upload and upload a corrected file.');
      if (before.status !== 'PENDING') throw conflict(`Only pending entries can be edited. Return this ${before.status.toLowerCase()} entry to pending first.`);
      await assertPeriodOpen(tx, before.periodId);

      const workDate = isoDate(before.workDate)!;
      const span = absoluteSpan(workDate, input.timeIn, input.timeOut);
      const regularMinutes = input.regularHours ? Math.round(Number(input.regularHours) * 60) : null;
      if (regularMinutes !== null && regularMinutes > span.end - span.start) {
        throw badRequest('The RG hours are longer than the shift', [{ path: 'regularHours', message: 'Longer than the shift' }]);
      }
      const nearby = await tx.dtrEntry.findMany({
        where: { employeeId: before.employeeId, id: { not: id }, workDate: { gte: new Date(before.workDate.getTime() - DAY_MS), lte: new Date(before.workDate.getTime() + DAY_MS) } },
        select: { workDate: true, timeIn: true, timeOut: true },
      });
      const clash = nearby.find((o) => {
        if (!o.timeIn || !o.timeOut) return false;
        const s = absoluteSpan(isoDate(o.workDate)!, o.timeIn, o.timeOut);
        return s.start < span.end && span.start < s.end;
      });
      if (clash) throw conflict(`This shift overlaps the guard's shift on ${isoDate(clash.workDate)}, ${clash.timeIn}–${clash.timeOut}`);

      const shift = { workDate, timeIn: input.timeIn, timeOut: input.timeOut, scheduledIn: before.scheduledIn, scheduledOut: before.scheduledOut, isRestDay: input.isRestDay, regularMinutes, breakMinutes: before.breakMinutes };
      const calc = entryHours(shift, await loadHolidays(tx, before.detachmentId, workDate, workDate));
      await tx.dtrEntry.update({
        where: { id },
        data: { timeIn: input.timeIn, timeOut: input.timeOut, isRestDay: input.isRestDay, regularMinutes, dayType: calc.dayType, lateMinutes: calc.lateMinutes, undertimeMinutes: calc.undertimeMinutes },
      });
      await tx.dtrEntryHours.deleteMany({ where: { entryId: id } });
      await tx.dtrEntryHours.createMany({
        data: Object.entries(calc.hours).map(([category, h]) => ({ entryId: id, category: category as HourCategory, hours: h.toFixed(2) })),
      });
      const hoursOf = (rows: Array<{ category: string; hours: { toFixed(n: number): string } }>) => Object.fromEntries(rows.map((h) => [h.category, h.hours.toFixed(2)]));
      await audit(tx, req, {
        action: 'dtrEntry.update',
        entity: 'dtr_entry',
        entityId: id,
        before: { timeIn: before.timeIn, timeOut: before.timeOut, isRestDay: before.isRestDay, regularMinutes: before.regularMinutes, hours: hoursOf(before.hours) },
        after: { ...shift, hours: Object.fromEntries(Object.entries(calc.hours).map(([c, h]) => [c, h.toFixed(2)])) },
      });
      return { id };
    });
  });

  /** Removes an entry that isn't approved, e.g. a shift the guard didn't work. Approved entries go back to pending first. */
  app.delete('/dtr/entries/:id', { preHandler: requireDtr('upload') }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await tx.dtrEntry.findUnique({ where: { id }, include: { hours: true } });
      if (!before) throw notFound('DTR entry');
      await assertDetachments(req, 'upload', [before.detachmentId]);
      if (before.status === 'APPROVED') throw conflict('Approved entries can\'t be deleted. Return it to pending first.');
      await assertPeriodOpen(tx, before.periodId);
      await tx.dtrEntry.delete({ where: { id } });
      await audit(tx, req, { action: 'dtrEntry.delete', entity: 'dtr_entry', entityId: id, before });
      return { id };
    });
  });

  /**
   * Recomputes the day type and hours of a period's entries, e.g. after a holiday was added.
   * Approvals are kept: only the holiday calendar can change the result. Cut-off totals are kept
   * as entered: they have no times to recompute from.
   */
  app.post('/dtr/entries/recalculate', { preHandler: requirePermission('dtr.upload') }, async (req) => {
    const { periodId } = PeriodBody.parse(req.body);
    return prisma.$transaction(
      async (tx) => {
        await assertPeriodOpen(tx, periodId);
        const { entries, changed } = await recalculateEntries(tx, { periodId });
        await audit(tx, req, { action: 'dtrEntry.recalculate', entity: 'payroll_period', entityId: periodId, after: { changed } });
        return { entries, changed };
      },
      { timeout: 120_000 },
    );
  });
};
