import { describe, expect, it } from 'vitest';
import { canTransitionPeriod, cutoffDates, periodAcceptsInputs } from './periods.js';

describe('period lifecycle', () => {
  it('allows Open → Locked → Finalized', () => {
    expect(canTransitionPeriod('OPEN', 'LOCKED')).toBe(true);
    expect(canTransitionPeriod('LOCKED', 'FINALIZED')).toBe(true);
  });

  it('allows reopening a locked period', () => {
    expect(canTransitionPeriod('LOCKED', 'OPEN')).toBe(true);
  });

  it('never leaves Finalized', () => {
    expect(canTransitionPeriod('FINALIZED', 'OPEN')).toBe(false);
    expect(canTransitionPeriod('FINALIZED', 'LOCKED')).toBe(false);
  });

  it('cannot skip from Open to Finalized', () => {
    expect(canTransitionPeriod('OPEN', 'FINALIZED')).toBe(false);
  });

  it('only accepts inputs while open', () => {
    expect(periodAcceptsInputs('OPEN')).toBe(true);
    expect(periodAcceptsInputs('LOCKED')).toBe(false);
    expect(periodAcceptsInputs('FINALIZED')).toBe(false);
  });
});

describe('cutoffDates', () => {
  it('gives the 1st–15th for the first half', () => {
    expect(cutoffDates('2026-08', 'FIRST')).toEqual({ code: '2026-08-A', startDate: '2026-08-01', endDate: '2026-08-15' });
  });

  it('ends the second half on the last day of the month', () => {
    expect(cutoffDates('2026-08', 'SECOND').endDate).toBe('2026-08-31');
    expect(cutoffDates('2026-09', 'SECOND').endDate).toBe('2026-09-30');
    expect(cutoffDates('2028-02', 'SECOND')).toEqual({ code: '2028-02-B', startDate: '2028-02-16', endDate: '2028-02-29' });
    expect(cutoffDates('2026-02', 'SECOND').endDate).toBe('2026-02-28');
  });
});
