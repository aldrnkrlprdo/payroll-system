import { z } from 'zod';

export const Role = z.enum(['ADMIN', 'PAYROLL_OFFICER', 'APPROVER', 'BILLING', 'VIEWER']);
export type Role = z.infer<typeof Role>;

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Admin',
  PAYROLL_OFFICER: 'Time & Expense',
  APPROVER: 'Approver / Reviewer',
  BILLING: 'Billing / Collections',
  VIEWER: 'Viewer',
};

export const Permission = z.enum([
  'users.manage',
  'govTables.manage',
  'settings.manage',
  'periods.reopen',
  'employees.read',
  'employees.write',
  'employees.readSensitive',
  'clients.read',
  'clients.write',
  'dtr.upload',
  'dtr.approve',
  'expenses.file',
  'expenses.approve',
  'payroll.compute',
  'periods.lockFinalize',
  'billing.manage',
  'payments.manage',
  'reports.read',
  'reports.export',
]);
export type Permission = z.infer<typeof Permission>;

const ALL = Permission.options;

/**
 * Role → permissions: what a role may do through the API, which enforces them. A role holds what its
 * modules (ROLE_MODULES) need, e.g. reading employees to pick one on an expense.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  ADMIN: ALL,
  // DTR uploads, expenses and payroll, with the payroll register and BOC file.
  PAYROLL_OFFICER: ['employees.read', 'employees.readSensitive', 'dtr.upload', 'expenses.file', 'expenses.approve', 'payroll.compute', 'reports.read', 'reports.export'],
  APPROVER: ['dtr.approve', 'reports.read', 'reports.export'],
  BILLING: ['clients.read', 'billing.manage', 'payments.manage', 'reports.read', 'reports.export'],
  VIEWER: ['reports.read'],
};

/** The app's modules, as the menu lists them. */
export const Module = z.enum([
  'employees',
  'clients',
  'dtrEntry',
  'dtrUpload',
  'dtrReview',
  'leaveSummary',
  'periods',
  'expenses',
  'payroll',
  'statements',
  'collections',
  'reports',
  'users',
  'rates',
  'settings',
]);
export type Module = z.infer<typeof Module>;

/**
 * Role → the modules its menu shows and its users can open. Everyone enters their own DTR on DTR
 * Entry, and leave goes from there to DTR Review and the Leave Summary.
 */
export const ROLE_MODULES: Record<Role, readonly Module[]> = {
  ADMIN: Module.options,
  PAYROLL_OFFICER: ['dtrEntry', 'dtrUpload', 'leaveSummary', 'expenses', 'payroll', 'reports'],
  APPROVER: ['dtrEntry', 'dtrReview', 'leaveSummary', 'reports'],
  BILLING: ['dtrEntry', 'statements', 'collections', 'reports'],
  // Read-only payroll and billing.
  VIEWER: ['dtrEntry', 'payroll', 'statements', 'collections'],
};

export const canOpen = (role: Role, module: Module) => ROLE_MODULES[role].includes(module);

/**
 * Per-detachment DTR access on top of the role's: users of these roles listed on a detachment as a
 * DTR uploader (UPLOAD) or as its primary or secondary approver (REVIEW) get DTR Upload or DTR
 * Review for those detachments only. The roles holding dtr.upload or dtr.approve already have every
 * detachment.
 */
export const DTR_UPLOAD_GRANT_ROLES: readonly Role[] = ['APPROVER', 'BILLING'];
export const DTR_REVIEW_GRANT_ROLES: readonly Role[] = ['PAYROLL_OFFICER', 'BILLING'];

/** The detachments a user has DTR Upload or DTR Review for: every one, or these ids (none: no access). */
export type DtrScope = 'ALL' | number[];
export interface DtrScopes {
  upload: DtrScope;
  review: DtrScope;
}
export const scopeHas = (scope: DtrScope, detachmentId: number) => scope === 'ALL' || scope.includes(detachmentId);
export const scopeEmpty = (scope: DtrScope) => scope !== 'ALL' && scope.length === 0;

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
