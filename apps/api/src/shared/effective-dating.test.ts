import { describe, expect, it, vi } from 'vitest';
import { deleteFromChain, editInChain, type AffectedDates, type DatedRow } from './effective-dating.js';
import { isoDate, toDate } from './format.js';

const row = (id: number, from: string, to: string | null): DatedRow => ({ id, effectiveFrom: toDate(from)!, effectiveTo: toDate(to) });
// Jan rate ended by the Jul rate, which is current.
const chain = [row(1, '2026-01-01', '2026-06-30'), row(2, '2026-07-01', null)];

function change(id: number) {
  const ends: Array<[number, string | null]> = [];
  const guarded: Array<{ from: string; to: string | null }> = [];
  return {
    ends,
    guarded,
    change: {
      label: 'test rate',
      chain,
      id,
      guard: vi.fn(async (d: AffectedDates) => void guarded.push({ from: isoDate(d.from)!, to: isoDate(d.to) })),
      setEnd: vi.fn(async (prevId: number, effectiveTo: Date | null) => void ends.push([prevId, isoDate(effectiveTo)])),
    },
  };
}

describe('editInChain', () => {
  it('moves the end of the rate before when the start moves', async () => {
    const c = change(2);
    await editInChain(c.change, '2026-08-01');
    expect(c.ends).toEqual([[1, '2026-07-31']]);
    // Jul is affected too: it now falls under the January rate.
    expect(c.guarded).toEqual([{ from: '2026-07-01', to: null }]);
  });

  it('covers the earlier dates when the start moves back', async () => {
    const c = change(2);
    await editInChain(c.change, '2026-05-01');
    expect(c.ends).toEqual([[1, '2026-04-30']]);
    expect(c.guarded).toEqual([{ from: '2026-05-01', to: null }]);
  });

  it('leaves the rate before alone when only the values change', async () => {
    const c = change(2);
    await editInChain(c.change, '2026-07-01');
    expect(c.ends).toEqual([]);
  });

  it('keeps the order of the chain', async () => {
    await expect(editInChain(change(2).change, '2026-01-01')).rejects.toThrow('must start after the one before it (2026-01-01)');
    await expect(editInChain(change(1).change, '2026-07-01')).rejects.toThrow('must start before the one after it (2026-07-01)');
  });

  it('stops before changing anything when the guard refuses', async () => {
    const c = change(2);
    c.change.guard.mockRejectedValueOnce(new Error('used by a finalized payroll'));
    await expect(editInChain(c.change, '2026-08-01')).rejects.toThrow('used by a finalized payroll');
    expect(c.ends).toEqual([]);
  });
});

describe('deleteFromChain', () => {
  it('makes the rate before current again when the current one goes', async () => {
    const c = change(2);
    await deleteFromChain(c.change);
    expect(c.ends).toEqual([[1, null]]);
    expect(c.guarded).toEqual([{ from: '2026-07-01', to: null }]);
  });

  it('leaves a gap only when there is no rate before', async () => {
    const c = change(1);
    await deleteFromChain(c.change);
    expect(c.ends).toEqual([]);
    expect(c.guarded).toEqual([{ from: '2026-01-01', to: '2026-06-30' }]);
  });

  it('reports a missing row', async () => {
    await expect(deleteFromChain(change(9).change)).rejects.toThrow('Test rate not found');
  });
});
