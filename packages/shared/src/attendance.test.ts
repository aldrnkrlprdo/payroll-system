import { describe, expect, it } from 'vitest';
import { creditedLeaveDays, leaveDaysInRange } from './attendance.js';

describe('leaveDaysInRange', () => {
  const leave = { startDate: '2026-10-14', endDate: '2026-10-17', days: 4 };

  it('counts a leave inside the range in full', () => {
    expect(leaveDaysInRange({ startDate: '2026-10-03', endDate: '2026-10-04', days: 1.5 }, '2026-10-01', '2026-10-15')).toBe(1.5);
  });

  it('prorates a leave that spans two cut-offs', () => {
    expect(leaveDaysInRange(leave, '2026-10-01', '2026-10-15')).toBe(2);
    expect(leaveDaysInRange(leave, '2026-10-16', '2026-10-31')).toBe(2);
  });

  it('is zero outside the range', () => {
    expect(leaveDaysInRange(leave, '2026-11-01', '2026-11-15')).toBe(0);
  });
});

describe('creditedLeaveDays', () => {
  const vl = (startDate: string, endDate: string, days: number) => ({ startDate, endDate, days });

  it('pays leave in full while the credits last', () => {
    expect(creditedLeaveDays([vl('2026-03-02', '2026-03-03', 2)], 5, '2026-03-01', '2026-03-15')).toEqual({ usedBefore: 0, inPeriod: 2, paid: 2, unpaid: 0 });
  });

  it("uses the credits on the year's earlier leave first, and leaves the rest unpaid", () => {
    const leaves = [vl('2026-02-02', '2026-02-05', 4), vl('2026-03-02', '2026-03-04', 3), vl('2025-12-29', '2025-12-31', 3)];
    expect(creditedLeaveDays(leaves, 5, '2026-03-01', '2026-03-15')).toEqual({ usedBefore: 4, inPeriod: 3, paid: 1, unpaid: 2 });
  });

  it('pays nothing once the credits are used up', () => {
    expect(creditedLeaveDays([vl('2026-01-05', '2026-01-09', 5), vl('2026-06-01', '2026-06-01', 1)], 5, '2026-06-01', '2026-06-15').paid).toBe(0);
  });

  it('starts the year with full credits', () => {
    expect(creditedLeaveDays([vl('2025-12-01', '2025-12-05', 5), vl('2026-01-02', '2026-01-02', 1)], 5, '2026-01-01', '2026-01-15')).toEqual({ usedBefore: 0, inPeriod: 1, paid: 1, unpaid: 0 });
  });
});
