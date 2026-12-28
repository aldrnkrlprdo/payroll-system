import {
  ADD_ON_APPLIES_TO_LABELS,
  ADD_ON_TYPE_LABELS,
  ALLOWANCE_BASIS_LABELS,
  ALLOWANCE_KIND_LABELS,
  EMPLOYEE_ALLOWANCE_MODE_LABELS,
  ALLOWANCE_SCOPE_LABELS,
  APPROVAL_STATUS_LABELS,
  BILLING_DEDUCTION_BASE_LABELS,
  DAY_TYPE_LABELS,
  EMPLOYMENT_STATUS_LABELS,
  EXPENSE_STATUS_LABELS,
  GOV_AGENCY_LABELS,
  HISTORY_EXCLUDED_ACTIONS,
  HISTORY_SCOPES,
  HOLIDAY_TYPE_LABELS,
  LEAVE_TYPE_LABELS,
  LOAN_STATUS_LABELS,
  PAY_FREQUENCY_LABELS,
  PAYMENT_METHOD_LABELS,
  PERIOD_HALF_LABELS,
  RATE_TYPE_LABELS,
  ROLE_LABELS,
  STATEMENT_STATUS_LABELS,
  historyLabel,
  maskNumber,
  type HistoryChange,
  type HistoryEntry,
  type HistoryScope,
} from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { changedKeys } from '../../core/audit/audit.js';

// Turns audit log entries into a page's history: what was done, by whom, to what, and what changed.

/** Bookkeeping fields left out of the changes. */
const IGNORED_FIELDS = new Set(['id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'passwordHash', 'lastLoginAt', 'sensitiveMasked', 'sensitiveChanged']);
/** Fields that name what an entry was done to, in order of preference. */
const SUBJECT_FIELDS = ['employee', 'fullName', 'name', 'username', 'code', 'description', 'type', 'category'];
/** Account and ID numbers: only their last 4 characters are shown. */
const SENSITIVE_FIELDS = new Set(['bankAccount', 'tin', 'sssNo', 'philhealthNo', 'pagibigNo', 'bocMotherAccount']);
/** Peso amounts. */
const MONEY_FIELDS = new Set(['amount', 'principal', 'amortization', 'dailyRate', 'monthlyRate', 'fee', 'total', 'netPay', 'grossPay']);
const MAX_VALUE = 80;

/** Field labels as on the forms; other fields are put in words from their names. */
const FIELD_LABELS: Record<string, string> = {
  employeeNo: 'Employee ID',
  lastName: 'Last name',
  firstName: 'First name',
  middleName: 'Middle name',
  fullName: 'Name',
  taxStatus: 'Tax status',
  maritalStatus: 'Marital status',
  contractualDeductions: 'Deductions taken (contractual)',
  dateOfBirth: 'Date of birth',
  bankAccount: 'Bank account',
  tin: 'TIN number',
  sssNo: 'SSS number',
  philhealthNo: 'PhilHealth number',
  pagibigNo: 'Pag-IBIG number',
  licenseNo: 'License number',
  licenseExpiry: 'License expiry date',
  dateHired: 'Date hired',
  statusEffectiveDate: 'Status effectivity',
  payFrequency: 'Payroll frequency',
  rate: 'Rate wage',
  rateType: 'Rate type',
  dailyRate: 'Daily rate',
  monthlyRate: 'Monthly salary',
  principal: 'Total loan amount',
  amortization: 'Amount per deduction',
  grantedDate: 'Loan granted date',
  startDate: 'From date',
  endDate: 'Until date',
  isActive: 'Active',
  receivedDate: 'Date received',
  buCode: 'BU code',
  vatRate: 'VAT rate',
  hoursPerDay: 'Hours per day',
  cutoffsPerYear: 'Cut-offs per year',
  firstCutoffEndDay: 'First cut-off ends on day',
  bocCompanyCode: 'BOC company code',
  bocMotherAccount: 'BOC mother account',
  sss: 'SSS',
  sssEc: 'SSS EC',
  philhealth: 'PhilHealth',
  pagibig: 'Pag-IBIG',
  showOnPayslip: 'Show on payslips',
  mode: 'Applies as',
};

/** Labels of coded values, by field. */
const VALUE_LABELS: Record<string, Record<string, string>> = {
  status: { ...EMPLOYMENT_STATUS_LABELS, ...LOAN_STATUS_LABELS, ...STATEMENT_STATUS_LABELS, ...EXPENSE_STATUS_LABELS, ...APPROVAL_STATUS_LABELS },
  rateType: RATE_TYPE_LABELS,
  payFrequency: PAY_FREQUENCY_LABELS,
  agency: GOV_AGENCY_LABELS,
  role: ROLE_LABELS,
  method: PAYMENT_METHOD_LABELS,
  half: PERIOD_HALF_LABELS,
  dayType: DAY_TYPE_LABELS,
  leaveType: LEAVE_TYPE_LABELS,
  kind: ALLOWANCE_KIND_LABELS,
  basis: { ...ALLOWANCE_BASIS_LABELS, ...BILLING_DEDUCTION_BASE_LABELS },
  scope: ALLOWANCE_SCOPE_LABELS,
  mode: EMPLOYEE_ALLOWANCE_MODE_LABELS,
};
/** Coded values whose labels depend on the record, by audited noun. */
const ENTITY_VALUE_LABELS: Record<string, Record<string, Record<string, string>>> = {
  holiday: { type: HOLIDAY_TYPE_LABELS },
  addOnRate: { appliesTo: ADD_ON_APPLIES_TO_LABELS, type: ADD_ON_TYPE_LABELS },
};
/** Field labels that depend on the record, by audited noun. */
const ENTITY_FIELD_LABELS: Record<string, Record<string, string>> = {
  loan: { agency: "Gov't agency", type: 'Loan type', status: 'Loan status' },
  allowance: { name: 'Allowance', amount: 'Amount' },
  addOnRate: { name: 'Name / description', percent: 'Rate' },
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

const short = (text: string) => (text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE - 1)}…` : text);

/** "grantedDate" → "Granted date", unless the form calls it something else. */
function fieldName(key: string, entity = ''): string {
  const named = ENTITY_FIELD_LABELS[entity]?.[key];
  if (named) return named;
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
/** "2026-11-01" → "Nov 1, 2026"; a timestamp also gets its Manila time. */
function dateText(iso: string): string {
  const dateOnly = DATE.test(iso);
  return new Date(dateOnly ? `${iso}T00:00:00Z` : iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: dateOnly ? 'UTC' : 'Asia/Manila',
    ...(dateOnly ? {} : { hour: 'numeric', minute: '2-digit' }),
  });
}

/** One item of a list (a signatory, a loan type), by its name. */
function itemText(item: Json, entity: string): string {
  for (const k of ['name', 'label', 'code', 'title', 'type']) if (typeof item[k] === 'string' && item[k]) return item[k] as string;
  return Object.entries(item)
    .filter(([k]) => !IGNORED_FIELDS.has(k))
    .map(([k, v]) => `${fieldName(k, entity)} ${show(v, k, entity) ?? '—'}`)
    .join(', ');
}

/** A stored value in words, as one short line. */
function show(v: unknown, key: string, entity = ''): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.length ? short(v.map((item) => (isObject(item) ? itemText(item, entity) : (show(item, key, entity) ?? '—'))).join(', ')) : 'None';
  if (isObject(v)) return short(itemText(v, entity));
  const text = String(v);
  if (SENSITIVE_FIELDS.has(key)) return text === '(set)' ? 'Set' : /[*•]/.test(text) ? text : maskNumber(text);
  const label = (ENTITY_VALUE_LABELS[entity]?.[key] ?? VALUE_LABELS[key])?.[text];
  if (label) return label;
  if (MONEY_FIELDS.has(key) && /^-?\d+(\.\d+)?$/.test(text)) {
    return `₱${Number(text).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (DATE.test(text) || DATE_TIME.test(text)) return dateText(text);
  // Other codes, e.g. "SEMI_MONTHLY" → "Semi monthly".
  if (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(text)) return text.charAt(0) + text.slice(1).toLowerCase().replace(/_/g, ' ');
  return short(text);
}

function subjectOf(...snapshots: unknown[]): string | null {
  for (const s of snapshots) {
    if (!isObject(s)) continue;
    for (const key of SUBJECT_FIELDS) {
      const v = s[key];
      if (typeof v === 'string' && v.trim()) return v;
    }
  }
  return null;
}

/** What changed, field by field; a group of fields (a rate, a Settings section) by each of its fields. */
function changesOf(before: unknown, after: unknown, entity: string, prefix = ''): HistoryChange[] {
  if (!isObject(before) || !isObject(after)) return [];
  const rows = changedKeys(before, after)
    .filter((k) => !IGNORED_FIELDS.has(k))
    .flatMap((k): HistoryChange[] => {
      const [b, a] = [before[k], after[k]];
      const field = `${prefix}${fieldName(k, entity)}`;
      if ((isObject(b) || isObject(a)) && (isObject(b) || b == null) && (isObject(a) || a == null)) return changesOf(b ?? {}, a ?? {}, entity, `${field} › `);
      return [{ field, before: show(b, k, entity), after: show(a, k, entity) }];
    });
  // A sensitive number still changed when its last 4 did not (or it was recorded only as set).
  const sensitiveChanged = Array.isArray(after.sensitiveChanged) ? (after.sensitiveChanged as string[]) : [];
  for (const k of sensitiveChanged) {
    const field = `${prefix}${fieldName(k, entity)}`;
    if (rows.some((r) => r.field === field)) continue;
    const shown = show(after[k], k, entity);
    rows.push({ field, before: show(before[k], k, entity), after: shown && shown !== 'Set' ? `${shown} (changed)` : 'Changed' });
  }
  return rows;
}

/** A note for entries that are not a single record, e.g. a bulk approval of `ids`. */
function noteOf(after: unknown): string | null {
  if (!isObject(after)) return null;
  const parts: string[] = [];
  if (Array.isArray(after.ids)) parts.push(`${after.ids.length} ${after.ids.length === 1 ? 'entry' : 'entries'}`);
  if (typeof after.lines === 'number') parts.push(`${after.lines} employees`);
  if (typeof after.remarks === 'string' && after.remarks) parts.push(`“${short(after.remarks)}”`);
  return parts.length ? parts.join(' · ') : null;
}

/**
 * An added or deleted add-on rate in one line, as its list shows it, e.g.
 * "Total confirmed hours · Deduction 7% · All detachments · from Dec 1, 2026".
 */
function addOnNote(action: string, snapshot: unknown): string | null {
  const [noun, verb] = action.split('.');
  if (noun !== 'addOnRate' || (verb !== 'create' && verb !== 'delete') || !isObject(snapshot)) return null;
  const s = snapshot;
  const parts = [show(s.appliesTo, 'appliesTo', noun), [show(s.type, 'type', noun), s.percent].filter(Boolean).join(' '), show(s.detachment, 'detachment', noun)];
  if (s.effectiveFrom) parts.push(`from ${show(s.effectiveFrom, 'effectiveFrom', noun)}`);
  return parts.filter(Boolean).join(' · ') || null;
}

type AuditRow = Prisma.AuditLogGetPayload<{ include: { user: { select: { fullName: true } } } }>;

/** The payroll period an entry was about: a period's own entries, a payroll run's, or a record naming its period. */
function periodRef(row: AuditRow): { periodId?: number; runId?: number } {
  // The period an entry names comes first: a payroll run may since have been replaced.
  for (const s of [row.after, row.before]) if (isObject(s) && typeof s.periodId === 'number') return { periodId: s.periodId };
  if (row.entity === 'payroll_period' && row.entityId) return { periodId: Number(row.entityId) };
  if (row.entity === 'payroll_run' && row.entityId) return { runId: Number(row.entityId) };
  return {};
}

/** "2026-10-A · Oct 1 – Oct 15, 2026". */
const periodText = (p: { code: string; startDate: Date; endDate: Date }) =>
  `${p.code} · ${dateText(p.startDate.toISOString().slice(0, 10)).replace(/, \d{4}$/, '')} – ${dateText(p.endDate.toISOString().slice(0, 10))}`;

/** Looks up the runs and periods that history entries refer to (implemented by the repository). */
export interface PeriodLookup {
  runs(ids: number[]): Promise<{ id: number; periodId: number }[]>;
  periods(ids: number[]): Promise<{ id: number; code: string; startDate: Date; endDate: Date }[]>;
}

/** The payroll period of each entry that was about one, by entry id. */
export async function periodsOf(lookup: PeriodLookup, rows: readonly AuditRow[]): Promise<Map<bigint, string>> {
  const refs = rows.map((r) => [r, periodRef(r)] as const);
  const runIds = [...new Set(refs.flatMap(([, x]) => (x.runId ? [x.runId] : [])))];
  const runs = runIds.length ? await lookup.runs(runIds) : [];
  const runPeriod = new Map(runs.map((r) => [r.id, r.periodId]));
  const periodIds = [...new Set(refs.flatMap(([, x]) => { const id = x.periodId ?? (x.runId ? runPeriod.get(x.runId) : undefined); return id ? [id] : []; }))];
  const periods = periodIds.length ? await lookup.periods(periodIds) : [];
  const byId = new Map(periods.map((p) => [p.id, periodText(p)]));
  const out = new Map<bigint, string>();
  for (const [row, x] of refs) {
    const id = x.periodId ?? (x.runId ? runPeriod.get(x.runId) : undefined);
    // A deleted period is no longer there: its entry still has its code.
    const text = (id && byId.get(id)) ?? (row.entity === 'payroll_period' && isObject(row.before) && typeof row.before.code === 'string' ? row.before.code : null);
    if (text) out.set(row.id, text);
  }
  return out;
}

export function toHistoryEntry(row: AuditRow, period: string | null = null): HistoryEntry {
  // A period's code is not repeated as what the entry was done to.
  const subject = subjectOf(row.after, row.before);
  return {
    id: Number(row.id),
    at: row.createdAt.toISOString(),
    user: row.user?.fullName ?? null,
    action: row.action,
    label: historyLabel(row.action),
    period,
    subject: period && subject && period.startsWith(subject) ? null : subject,
    changes: changesOf(row.before, row.after, row.action.split('.')[0] ?? ''),
    note: noteOf(row.after) ?? addOnNote(row.action, row.after ?? row.before),
  };
}

/** Matches an entry whose before or after snapshot has `field` equal to `id`. */
const snapshotHas = (field: string, id: number): Prisma.AuditLogWhereInput[] => [
  { after: { path: [field], equals: id } },
  { before: { path: [field], equals: id } },
];

export interface HistoryFilter {
  /** On a detail page: the record it shows. */
  subjectId?: number;
  /** The employee's loans on an employee's page: loan entries recorded before they named the employee. */
  loanIds?: number[];
  /** Entries older than this one. */
  before?: number;
}

/** The entries about one record on a detail page: the record itself and those that belong to it. */
function subjectWhere(scope: HistoryScope, id: number, loanIds: number[]): Prisma.AuditLogWhereInput | null {
  const entityId = String(id);
  switch (scope) {
    case 'employees':
      return {
        OR: [
          { entity: 'employee', entityId },
          ...snapshotHas('employeeId', id),
          ...(loanIds.length ? [{ entity: 'employee_loan', entityId: { in: loanIds.map(String) } }] : []),
        ],
      };
    case 'clients':
      return { OR: [{ entity: 'client', entityId }, ...snapshotHas('clientId', id)] };
    case 'billing':
      return { entity: 'billing_statement', entityId };
    case 'dtrUpload':
      return { entity: 'dtr_import', entityId };
    default:
      return null;
  }
}

/** Audit log filter for a page's history. */
export function historyWhere(scope: HistoryScope, f: HistoryFilter = {}): Prisma.AuditLogWhereInput {
  const { actions } = HISTORY_SCOPES[scope];
  return {
    AND: [
      { OR: actions.flatMap((a) => [{ action: a }, { action: { startsWith: `${a}.` } }]) },
      ...(f.subjectId ? [subjectWhere(scope, f.subjectId, f.loanIds ?? []) ?? {}] : []),
      ...(f.before ? [{ id: { lt: BigInt(f.before) } }] : []),
      { action: { notIn: [...HISTORY_EXCLUDED_ACTIONS] } },
    ],
  };
}
