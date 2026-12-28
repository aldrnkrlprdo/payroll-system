import { z } from 'zod';
import type { Permission } from './roles.js';

// Page history: the audit log entries of what was done on a page, for the history panel.

/** A page whose history the panel shows. */
export const HistoryScope = z.enum([
  'employees',
  'clients',
  'dtrUpload',
  'dtrReview',
  'periods',
  'expenses',
  'payroll',
  'billing',
  'collections',
  'users',
  'rates',
  'settings',
]);
export type HistoryScope = z.infer<typeof HistoryScope>;

/**
 * A page's history: the audit actions it shows (each `prefix.` of the action names, or a whole
 * name), and who may see it, as for the page itself.
 */
export const HISTORY_SCOPES: Record<HistoryScope, { actions: readonly string[]; permissions: readonly Permission[] }> = {
  employees: { actions: ['employee', 'loan', 'allowance'], permissions: ['employees.read'] },
  clients: { actions: ['client', 'detachment', 'billingRate', 'addOnRate'], permissions: ['clients.read'] },
  dtrUpload: { actions: ['dtrImport', 'employeeAlias'], permissions: ['dtr.upload'] },
  dtrReview: { actions: ['dtrEntry', 'leave'], permissions: ['dtr.upload', 'dtr.approve'] },
  periods: { actions: ['period'], permissions: ['payroll.compute', 'periods.lockFinalize', 'dtr.upload', 'dtr.approve', 'billing.manage'] },
  expenses: { actions: ['expense', 'expenseAttachment'], permissions: ['expenses.file', 'expenses.approve'] },
  payroll: { actions: ['payrollRun', 'payrollAdjustment', 'payslips'], permissions: ['payroll.compute', 'periods.lockFinalize', 'reports.read'] },
  billing: { actions: ['billing'], permissions: ['billing.manage', 'reports.read'] },
  collections: { actions: ['payment', 'paymentAttachment'], permissions: ['payments.manage', 'billing.manage', 'reports.read'] },
  users: { actions: ['user'], permissions: ['users.manage'] },
  rates: { actions: ['minimumWage', 'holiday', 'pagibigRate', 'philhealthRate'], permissions: ['govTables.manage', 'payroll.compute'] },
  settings: { actions: ['settings'], permissions: ['settings.manage', 'payroll.compute'] },
};

export const HistoryQuery = z.object({
  scope: HistoryScope,
  /** On a detail page: the employee, client, billing statement or DTR upload it shows. */
  subjectId: z.coerce.number().int().positive().optional(),
  /** Entries older than this one, for the next page. */
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type HistoryQuery = z.input<typeof HistoryQuery>;

export interface HistoryChange {
  field: string;
  before: string | null;
  after: string | null;
}

export interface HistoryEntry {
  id: number;
  at: string;
  /** Who did it; null for the system or a failed sign-in. */
  user: string | null;
  action: string;
  label: string;
  /** The payroll period it was about, e.g. "2026-10-A · Oct 1 – Oct 15, 2026", when it was about one. */
  period: string | null;
  /** What it was done to, e.g. the employee's name, when the entry records one. */
  subject: string | null;
  /** What changed, on an update. */
  changes: HistoryChange[];
  /** A one-line note, e.g. "12 entries" for a bulk approval. */
  note: string | null;
}

export interface HistoryPage {
  entries: HistoryEntry[];
  /** Pass as `before` for older entries; null at the start of the history. */
  next: number | null;
}

/** An account or ID number with all but its last 4 characters hidden, e.g. "********1234". */
export function maskNumber(value: string): string {
  const v = value.replace(/\s+/g, '');
  return v.length <= 4 ? '****' : `${'*'.repeat(v.length - 4)}${v.slice(-4)}`;
}

/** Audited actions that change nothing, left out of every history: it shows only changes. */
export const HISTORY_EXCLUDED_ACTIONS: readonly string[] = ['employee.view'];

const VERBS: Record<string, string> = {
  create: 'Added',
  update: 'Updated',
  delete: 'Deleted',
  save: 'Saved',
  approved: 'Approved',
  rejected: 'Rejected',
  pending: 'Reset to pending',
  lock: 'Locked',
  finalize: 'Finalized',
  reopen: 'Reopened',
  deactivate: 'Deactivated',
  compute: 'Computed',
  generate: 'Generated',
  issue: 'Issued',
  void: 'Voided',
  upload: 'Uploaded',
  commit: 'Committed',
  discard: 'Discarded',
  queue: 'Queued',
  recalculate: 'Recalculated',
};

const NOUNS: Record<string, string> = {
  employee: 'employee',
  loan: 'loan',
  allowance: 'allowance',
  employeeAlias: 'employee match',
  client: 'client',
  detachment: 'detachment',
  billingRate: 'billing rate',
  addOnRate: 'add-on rate',
  dtrImport: 'DTR upload',
  dtrEntry: 'DTR entries',
  leave: 'leave',
  attendanceFlag: 'attendance flag',
  period: 'period',
  expense: 'expense',
  expenseAttachment: 'expense attachment',
  payrollRun: 'payroll',
  payrollAdjustment: 'adjustment',
  payslips: 'payslips',
  billing: 'statement',
  payment: 'payment',
  paymentAttachment: 'payment image',
  user: 'user',
  minimumWage: 'minimum wage',
  holiday: 'holiday',
  pagibigRate: 'Pag-IBIG rate',
  philhealthRate: 'PhilHealth rate',
  settings: 'settings',
};

const LABELS: Record<string, string> = {
  login: 'Signed in',
  'login.failed': 'Failed sign-in',
  logout: 'Signed out',
  'billing.generate': 'Generated statements',
  'dtrEntry.recalculate': 'Recalculated DTR hours',
  'dtrEntry.update': 'Updated DTR entry',
  'dtrEntry.timesheet': 'Entered DTR on the Timesheet',
  'dtrEntry.submit': 'Submitted the Timesheet for approval',
  'dtrEntry.replaceRejected': 'Replaced rejected DTR with an upload',
  'leave.timesheet': 'Filed leave on the Timesheet',
  'dtrEntry.delete': 'Deleted DTR entry',
};

/** An audit action in words, e.g. "loan.deactivate" → "Deactivated loan". */
export function historyLabel(action: string): string {
  if (LABELS[action]) return LABELS[action];
  const [noun = '', verb = ''] = action.split('.');
  const v = VERBS[verb] ?? verb.charAt(0).toUpperCase() + verb.slice(1);
  return `${v} ${NOUNS[noun] ?? noun}`.trim();
}
