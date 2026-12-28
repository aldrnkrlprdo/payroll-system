import { describe, expect, it } from 'vitest';
import { toHistoryEntry } from '././history.rules.js';

const row = (fields: { action: string; before?: unknown; after?: unknown }) =>
  ({ id: 7n, createdAt: new Date('2026-11-01T02:00:00Z'), user: { fullName: 'Ana Cruz' }, before: null, after: null, ...fields }) as unknown as Parameters<typeof toHistoryEntry>[0];

describe('history entries', () => {
  it('lists what an update changed, without bookkeeping fields', () => {
    const e = toHistoryEntry(
      row({
        action: 'loan.update',
        before: { id: 3, type: 'Salary loan', amortization: '500.00', updatedAt: 'a' },
        after: { id: 3, type: 'Salary loan', amortization: '750.00', updatedAt: 'b' },
      }),
    );
    expect(e.label).toBe('Updated loan');
    expect(e.subject).toBe('Salary loan');
    expect(e.user).toBe('Ana Cruz');
    expect(e.changes).toEqual([{ field: 'Amount per deduction', before: '₱500.00', after: '₱750.00' }]);
  });

  it('shows only the last 4 digits of a bank account', () => {
    const e = toHistoryEntry(
      row({
        action: 'employee.update',
        before: { fullName: 'CRUZ, ANA', bankAccount: '********1111', status: 'ACTIVE' },
        after: { fullName: 'CRUZ, ANA', bankAccount: '********2222', status: 'ON_LEAVE', sensitiveChanged: ['bankAccount'] },
      }),
    );
    expect(e.changes).toEqual([
      { field: 'Bank account', before: '********1111', after: '********2222' },
      { field: 'Status', before: 'Active', after: 'On leave' },
    ]);
  });

  it('masks a number recorded in full, and notes a change older entries recorded only as set', () => {
    const settings = toHistoryEntry(
      row({ action: 'settings.update', before: { bank: { bocMotherAccount: '' } }, after: { bank: { bocMotherAccount: '900200000017' } } }),
    );
    expect(settings.changes).toEqual([{ field: 'Bank › BOC mother account', before: null, after: '********0017' }]);
    const old = toHistoryEntry(
      row({ action: 'employee.update', before: { bankAccount: '(set)' }, after: { bankAccount: '(set)', sensitiveChanged: ['bankAccount'] } }),
    );
    expect(old.changes).toEqual([{ field: 'Bank account', before: 'Set', after: 'Changed' }]);
  });

  it('shows a group of fields by each field, with labels and values in words', () => {
    const e = toHistoryEntry(
      row({
        action: 'employee.update',
        before: { rate: { rateType: 'AREA_MINIMUM', dailyRate: null, since: '2024-11-01' }, payFrequency: 'SEMI_MONTHLY' },
        after: { rate: { rateType: 'FIXED_DAILY', dailyRate: '700.00', since: '2026-11-03' }, payFrequency: 'WEEKLY' },
      }),
    );
    expect(e.changes).toEqual([
      { field: 'Rate wage › Rate type', before: 'Detachment minimum wage', after: 'Above minimum / fixed daily rate' },
      { field: 'Rate wage › Daily rate', before: null, after: '₱700.00' },
      { field: 'Rate wage › Since', before: 'Nov 1, 2024', after: 'Nov 3, 2026' },
      { field: 'Payroll frequency', before: 'Semi-monthly', after: 'Weekly' },
    ]);
  });

  it('shows the payroll period an entry was about, without repeating its code', () => {
    const e = toHistoryEntry(row({ action: 'period.create', after: { code: '2026-11-A', status: 'OPEN' } }), '2026-11-A · Nov 1 – Nov 15, 2026');
    expect(e.period).toBe('2026-11-A · Nov 1 – Nov 15, 2026');
    expect(e.subject).toBeNull();
  });

  it('notes a bulk change by its count', () => {
    const e = toHistoryEntry(row({ action: 'dtrEntry.approved', after: { ids: [1, 2, 3], decision: 'APPROVED' } }));
    expect(e.note).toBe('3 entries');
    expect(e.changes).toEqual([]);
  });

  it('shows an add-on rate change in words', () => {
    const before = { id: 1, clientId: 2, name: 'Contract discount 2026', detachment: 'All detachments', appliesTo: 'CONFIRMED_HOURS', type: 'DEDUCTION', percent: '7%', effectiveFrom: '2026-12-01', effectiveTo: null, status: 'Active' };
    const after = { ...before, detachment: 'ANGELES', type: 'ADD', percent: '5%', effectiveFrom: '2027-01-01', status: 'Inactive' };
    const e = toHistoryEntry(row({ action: 'addOnRate.update', before, after }));
    expect(e.label).toBe('Updated add-on rate');
    expect(e.subject).toBe('Contract discount 2026');
    expect(e.changes).toEqual([
      { field: 'Detachment', before: 'All detachments', after: 'ANGELES' },
      { field: 'Type', before: 'Deduction', after: 'Add' },
      { field: 'Rate', before: '7%', after: '5%' },
      { field: 'Effective from', before: 'Dec 1, 2026', after: 'Jan 1, 2027' },
      { field: 'Status', before: 'Active', after: 'Inactive' },
    ]);
  });

  it('sums up an added or deleted add-on rate in one line', () => {
    const s = { id: 1, clientId: 2, name: 'Contract discount 2026', detachment: 'All detachments', appliesTo: 'CONFIRMED_HOURS', type: 'DEDUCTION', percent: '7%', effectiveFrom: '2026-12-01', effectiveTo: null, status: 'Active' };
    const note = 'Total confirmed hours · Deduction 7% · All detachments · from Dec 1, 2026';
    expect(toHistoryEntry(row({ action: 'addOnRate.create', after: s })).note).toBe(note);
    expect(toHistoryEntry(row({ action: 'addOnRate.delete', before: s })).note).toBe(note);
  });
});
