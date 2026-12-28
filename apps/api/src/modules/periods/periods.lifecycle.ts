import type { PeriodStatus } from '@payroll/shared';
import { conflict } from '../../core/http/index.js';

// The period lifecycle as a state machine: Open → Locked → Finalized, with Locked → Open to
// correct inputs. Every status change goes through assertTransition, so an illegal move cannot
// be written anywhere else. Pure: no I/O, unit-tested in periods.lifecycle.test.ts.

export type PeriodTransition = 'lock' | 'reopen' | 'finalize';

interface TransitionRule {
  from: PeriodStatus;
  to: PeriodStatus;
  /** The refusal when the period is in another status. */
  refuse(code: string, status: string): string;
}

export const PERIOD_TRANSITIONS: Readonly<Record<PeriodTransition, TransitionRule>> = {
  lock: { from: 'OPEN', to: 'LOCKED', refuse: (code, status) => `Period ${code} is already ${status}` },
  reopen: { from: 'LOCKED', to: 'OPEN', refuse: (code, status) => `Only a locked period can be reopened; ${code} is ${status}` },
  finalize: { from: 'LOCKED', to: 'FINALIZED', refuse: (code, status) => `Only a locked period can be finalized; ${code} is ${status}` },
};

/** Returns the status the transition leads to, or throws 409 when the period cannot make it. */
export function assertTransition(period: { code: string; status: PeriodStatus }, transition: PeriodTransition): PeriodStatus {
  const rule = PERIOD_TRANSITIONS[transition];
  if (period.status !== rule.from) throw conflict(rule.refuse(period.code, period.status.toLowerCase()));
  return rule.to;
}

/** Only an open period may be deleted, and nothing may change once it is finalized. */
export function assertDeletable(period: { code: string; status: PeriodStatus }) {
  if (period.status !== 'OPEN') throw conflict(`Period ${period.code} is ${period.status.toLowerCase()}, so it can't be deleted`);
}

export function assertEditable(period: { code: string; status: PeriodStatus }) {
  if (period.status === 'FINALIZED') throw conflict(`Period ${period.code} is finalized and can no longer change`);
}

export interface LockReadiness {
  dtr: { pending: number };
  expenses: { filed: number };
  pendingLeave: number;
}

/** What still waits for a decision. A period locks only when this is empty. */
export function lockBlockers(c: LockReadiness): string[] {
  return [
    c.dtr.pending ? `${c.dtr.pending} employees have DTR entries pending review` : null,
    c.expenses.filed ? `${c.expenses.filed} expenses await approval` : null,
    c.pendingLeave ? `${c.pendingLeave} leave requests overlapping this cut-off await approval` : null,
  ].filter((b): b is string => b !== null);
}
