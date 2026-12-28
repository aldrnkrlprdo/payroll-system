import { describe, expect, it } from 'vitest';
import { assertDeletable, assertEditable, assertTransition, lockBlockers } from './periods.lifecycle.js';

const period = (status: 'OPEN' | 'LOCKED' | 'FINALIZED') => ({ code: '2026-10-A', status });

describe('period lifecycle', () => {
  it('allows Open → Locked → Finalized and Locked → Open', () => {
    expect(assertTransition(period('OPEN'), 'lock')).toBe('LOCKED');
    expect(assertTransition(period('LOCKED'), 'finalize')).toBe('FINALIZED');
    expect(assertTransition(period('LOCKED'), 'reopen')).toBe('OPEN');
  });

  it('refuses every other move with a 409 naming the period', () => {
    expect(() => assertTransition(period('LOCKED'), 'lock')).toThrow('Period 2026-10-A is already locked');
    expect(() => assertTransition(period('OPEN'), 'finalize')).toThrow('Only a locked period can be finalized; 2026-10-A is open');
    expect(() => assertTransition(period('FINALIZED'), 'reopen')).toThrow('Only a locked period can be reopened');
    try {
      assertTransition(period('FINALIZED'), 'lock');
    } catch (err) {
      expect((err as { statusCode: number }).statusCode).toBe(409);
    }
  });

  it('deletes only open periods and never edits finalized ones', () => {
    expect(() => assertDeletable(period('OPEN'))).not.toThrow();
    expect(() => assertDeletable(period('LOCKED'))).toThrow("is locked, so it can't be deleted");
    expect(() => assertEditable(period('LOCKED'))).not.toThrow();
    expect(() => assertEditable(period('FINALIZED'))).toThrow('can no longer change');
  });

  it('lists what blocks locking', () => {
    expect(lockBlockers({ dtr: { pending: 0 }, expenses: { filed: 0 }, pendingLeave: 0 })).toEqual([]);
    expect(lockBlockers({ dtr: { pending: 2 }, expenses: { filed: 1 }, pendingLeave: 3 })).toEqual([
      '2 employees have DTR entries pending review',
      '1 expenses await approval',
      '3 leave requests overlapping this cut-off await approval',
    ]);
  });
});
