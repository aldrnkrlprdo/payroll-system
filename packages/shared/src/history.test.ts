import { describe, expect, it } from 'vitest';
import { HISTORY_SCOPES, historyLabel } from './history.js';

describe('history labels', () => {
  it('puts an audit action in words', () => {
    expect(historyLabel('loan.deactivate')).toBe('Deactivated loan');
    expect(historyLabel('payrollAdjustment.create')).toBe('Added adjustment');
    expect(historyLabel('dtrEntry.approved')).toBe('Approved DTR entries');
    expect(historyLabel('login.failed')).toBe('Failed sign-in');
    expect(historyLabel('addOnRate.update')).toBe('Updated add-on rate');
  });

  it("shows add-on rate changes in a client's history", () => {
    expect(HISTORY_SCOPES.clients.actions).toContain('addOnRate');
  });

  it('gives every page someone who can see it', () => {
    for (const scope of Object.values(HISTORY_SCOPES)) {
      expect(scope.actions.length).toBeGreaterThan(0);
      expect(scope.permissions.length).toBeGreaterThan(0);
    }
  });
});
