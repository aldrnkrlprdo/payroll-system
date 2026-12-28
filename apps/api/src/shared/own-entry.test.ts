import { describe, expect, it } from 'vitest';
import { assertNotOwnEntries, isOwnEntry } from './own-entry.js';

describe('own data entry', () => {
  const me = { id: 5, employeeId: 30 };

  it('is the approver’s own DTR, or one from a DTR upload they made', () => {
    expect(isOwnEntry({ employeeId: 30 }, me)).toBe(true);
    expect(isOwnEntry({ employeeId: 12, import: { uploadedBy: 5 } }, me)).toBe(true);
    expect(isOwnEntry({ employeeId: 12, import: { uploadedBy: 7 } }, me)).toBe(false);
    expect(isOwnEntry({ employeeId: 12, import: null }, me)).toBe(false);
    // An account not linked to an employee has no DTR of its own.
    expect(isOwnEntry({ employeeId: 30 }, { id: 5, employeeId: null })).toBe(false);
  });

  it('refuses a decision that includes one', () => {
    expect(() => assertNotOwnEntries([{ employeeId: 12 }, { employeeId: 30 }], me, 'shifts')).toThrow(/1 of the selected shifts is your own/);
    expect(() => assertNotOwnEntries([{ employeeId: 12 }], me, 'shifts')).not.toThrow();
  });
});
