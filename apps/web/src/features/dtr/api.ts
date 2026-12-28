import type { ApprovalStatus, DayType, DtrIssue, DtrRawRow, HourCategory, ImportStatus, PeriodStatus } from '@payroll/shared';

export { dateTime } from '../../lib/reference';
export { PERIOD_STATUS_LABELS, periodLabel, usePeriods, type Period } from '../periods/api';

export interface DtrImportListRow {
  id: number;
  originalName: string;
  detachment: { id: number; name: string; client: string } | null;
  status: ImportStatus;
  rowCount: number;
  errorCount: number;
  uploadedBy: string | null;
  createdAt: string;
  committedAt: string | null;
}

export interface UploadResult {
  id: number;
  layout: 'summary' | 'list' | 'zenHours';
  rowCount: number;
  /** Days of leave marked in the file (a leave code in a day's RG cell). */
  leave?: number;
  errorCount: number;
  skipped: number;
  /** Employees not on timekeeping (fixed days, head office, officers) whose rows were skipped. */
  noDtr?: string[];
}

export interface DtrRowResult {
  /** Null for cut-off totals (Zen Hours), which span day types. */
  dayType: DayType | null;
  lateMinutes: number;
  undertimeMinutes: number;
  hours: Partial<Record<HourCategory, string>>;
}

export interface DtrImportRow {
  id: number;
  rowNumber: number;
  raw: DtrRawRow;
  employeeId: number | null;
  employeeName: string | null;
  /** The matched employee's number (the file's ID is raw.employeeNo). */
  employeeNo: string | null;
  issues: DtrIssue[];
  isValid: boolean;
  result: DtrRowResult | null;
}

/** A day of leave in an upload: a leave code in a DTR Summary day's RG cell, filed for approval on commit. */
export interface DtrImportLeave {
  rowNumber: number;
  /** As written in the file. */
  employeeNo: string | null;
  employeeId: number | null;
  employeeName: string | null;
  date: string | null;
  code: string;
  hours: string;
  issues: DtrIssue[];
  /** The filed leave's status once committed; null before. */
  status: ApprovalStatus | null;
}

export interface DtrImportDetail {
  id: number;
  originalName: string;
  status: ImportStatus;
  rowCount: number;
  errorCount: number;
  warningCount: number;
  uploadedBy: string | null;
  createdAt: string;
  committedAt: string | null;
  period: { id: number; code: string; startDate: string; endDate: string; status: PeriodStatus };
  detachment: { id: number; name: string; client: string };
  rows: DtrImportRow[];
  leave: DtrImportLeave[];
}
