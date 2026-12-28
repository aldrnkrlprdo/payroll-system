import { z } from 'zod';
import { ClockTime } from './clients.js';
import { IsoDate } from './employees.js';
import { HOUR_CATEGORY_INFO, HourCategory } from './hours.js';

export const ImportStatus = z.enum(['STAGED', 'VALIDATED', 'COMMITTED', 'DISCARDED']);
export type ImportStatus = z.infer<typeof ImportStatus>;

export const IMPORT_STATUS_LABELS: Record<ImportStatus, string> = {
  STAGED: 'Has errors',
  VALIDATED: 'Ready to commit',
  COMMITTED: 'Committed',
  DISCARDED: 'Discarded',
};

/**
 * A problem found on one DTR row. Errors block the commit; warnings are shown but don't
 * (e.g. a reliever who isn't assigned to the detachment).
 */
export interface DtrIssue {
  /** The template column the issue is about, or null for the whole row. */
  field: DtrField | null;
  message: string;
  severity: 'error' | 'warning';
}

/** Columns of the shift list layout (one row per shift, with Time In and Time Out), in order. */
export const DTR_FIELDS = [
  'employeeNo',
  'employeeName',
  'date',
  'timeIn',
  'timeOut',
  'scheduledIn',
  'scheduledOut',
  'restDay',
  'remarks',
] as const;
export type DtrListField = (typeof DTR_FIELDS)[number];

/**
 * Cells of the client's DTR Summary layout (one row per guard, RG and OT hours per day) that the
 * shift list doesn't have. A summary day is staged as a shift starting at the Shift Schedule's start.
 */
export const DTR_SUMMARY_FIELDS = ['shiftSchedule', 'regularHours', 'overtimeHours'] as const;

/**
 * Cells of the Zen Hours layout (one row per guard with the hours per category for the whole
 * cut-off, as on the client's billing summary). Its hours are keyed by category: raw.RWD_OT = "4".
 */
export type DtrField = DtrListField | (typeof DTR_SUMMARY_FIELDS)[number] | 'position' | HourCategory;

export const DTR_FIELD_LABELS: Record<DtrField, string> = {
  ...(Object.fromEntries(HourCategory.options.map((c) => [c, HOUR_CATEGORY_INFO[c].label])) as Record<HourCategory, string>),
  position: 'Position',
  employeeNo: 'Employee No',
  employeeName: 'Employee Name',
  date: 'Date',
  timeIn: 'Time In',
  timeOut: 'Time Out',
  scheduledIn: 'Scheduled In',
  scheduledOut: 'Scheduled Out',
  restDay: 'Rest Day',
  remarks: 'Remarks',
  shiftSchedule: 'Shift Schedule',
  regularHours: 'RG',
  overtimeHours: 'OT',
};

/**
 * A DTR row's cells as text, normalized where they could be read (dates "YYYY-MM-DD", times "HH:mm",
 * hours as a decimal such as "7.5"). Rows from a DTR Summary always have both regularHours and overtimeHours.
 */
export type DtrRawRow = Partial<Record<DtrField, string>>;

/** Whether a staged row came from the DTR Summary layout rather than the shift list. */
export const isSummaryRow = (raw: DtrRawRow) => raw.regularHours !== undefined || raw.overtimeHours !== undefined;

/** Whether a staged row came from the Zen Hours layout: a guard's hours for the whole cut-off. */
export const isZenHoursRow = (raw: DtrRawRow) => HourCategory.options.some((c) => raw[c] !== undefined);

export const ApprovalStatus = z.enum(['PENDING', 'APPROVED', 'REJECTED']);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const APPROVAL_STATUS_LABELS: Record<ApprovalStatus, string> = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
};

/** Approve, reject, or return DTR entries (or leave records) to pending. */
export const DecisionInput = z.object({
  ids: z.array(z.number().int().positive()).min(1, 'Select at least one').max(5000),
  decision: ApprovalStatus,
  remarks: z.string().trim().max(300).optional(),
});
export type DecisionInput = z.input<typeof DecisionInput>;

/**
 * A correction to one committed DTR entry. regularHours are a DTR Summary's RG hours, paid at the
 * regular rate before overtime; leave them empty to apply the 8-hour rule.
 */
export const DtrEntryInput = z.object({
  timeIn: ClockTime,
  timeOut: ClockTime,
  regularHours: z
    .string()
    .trim()
    .regex(/^\d{1,2}(\.\d{1,2})?$/, 'Enter hours, e.g. 8 or 7.5')
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  isRestDay: z.boolean(),
});
export type DtrEntryInput = z.input<typeof DtrEntryInput>;

/**
 * The signed-in employee's own shifts in a cut-off, entered on the Timesheet: the hours worked per branch and
 * day, and each day's shift. A shift is the key of a shift choice: its number in Settings → Shifts,
 * or DAY / NIGHT when Settings lists none. Hours past 8 are overtime, counted from the shift's start.
 */
export const TimesheetInput = z
  .object({
    periodId: z.number().int().positive(),
    shifts: z.record(IsoDate, z.string().trim().min(1)),
    cells: z
      .array(
        z.object({
          detachmentId: z.number().int().positive(),
          date: IsoDate,
          hours: z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/, 'Enter hours, e.g. 12 or 7.5'),
        }),
      )
      .max(2000),
    /**
     * Hours of leave per leave code and day, e.g. 8 or 4, up to a day's hours (Settings → Payroll);
     * each files leave of hours over the hours of a day for review.
     */
    leave: z
      .array(
        z.object({
          code: z.string().trim().min(1).max(10),
          date: IsoDate,
          hours: z
            .string()
            .trim()
            .regex(/^\d{1,2}(\.\d{1,2})?$/, 'Enter hours, e.g. 8 or 4')
            .refine((v) => Number(v) > 0, 'Enter hours, e.g. 8 or 4'),
        }),
      )
      .max(500)
      .default([]),
    /** Also submit the saved draft for approval: until then, DTR Review and Attendance don't see it. */
    submit: z.boolean().default(false),
  })
  .superRefine((t, ctx) => {
    const seen = new Set<string>();
    t.leave.forEach((l, i) => {
      if (seen.has(`${l.code}|${l.date}`)) ctx.addIssue({ code: 'custom', path: ['leave', i, 'hours'], message: 'Entered twice' });
      seen.add(`${l.code}|${l.date}`);
    });
    t.cells.forEach((c, i) => {
      const h = Number(c.hours);
      if (h > 24) ctx.addIssue({ code: 'custom', path: ['cells', i, 'hours'], message: 'More than 24 hours' });
      if (h > 0 && !t.shifts[c.date]) ctx.addIssue({ code: 'custom', path: ['shifts', c.date], message: 'Select the shift' });
    });
  });
export type TimesheetInput = z.input<typeof TimesheetInput>;
