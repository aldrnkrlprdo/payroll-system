import { describe, expect, it } from 'vitest';
import { addOnSnapshot, fitIntoChain } from './clients.chains.js';

/** A transaction stand-in holding one add-on chain and, optionally, an issued statement in its dates. */
function fakeTx(rows: Array<{ id: number; effectiveFrom: string; effectiveTo: string | null }>, issuedNo: string | null) {
  const updates: Array<{ id: number; effectiveTo: Date | null }> = [];
  const tx = {
    clientAddOnRate: {
      findMany: async () =>
        rows.map((r) => ({ id: r.id, effectiveFrom: new Date(`${r.effectiveFrom}T00:00:00Z`), effectiveTo: r.effectiveTo ? new Date(`${r.effectiveTo}T00:00:00Z`) : null })),
      update: async ({ where, data }: { where: { id: number }; data: { effectiveTo: Date | null } }) => updates.push({ id: where.id, effectiveTo: data.effectiveTo }),
    },
    billingStatement: { findFirst: async () => (issuedNo ? { statementNo: issuedNo } : null) },
  };
  return { tx: tx as never, updates };
}

const scope = { clientId: 1, detachmentId: 2, appliesTo: 'CONFIRMED_HOURS' as const };

describe('fitIntoChain', () => {
  it('ends the add-on before it the day before, and ends itself before the next one', async () => {
    const { tx, updates } = fakeTx([{ id: 1, effectiveFrom: '2026-01-01', effectiveTo: null }], null);
    expect(await fitIntoChain(tx, scope, '2026-09-01', null)).toBeNull();
    expect(updates.map((u) => [u.id, u.effectiveTo?.toISOString().slice(0, 10)])).toEqual([[1, '2026-08-31']]);
  });

  it('refuses to shorten an add-on an issued statement used', async () => {
    const { tx, updates } = fakeTx([{ id: 1, effectiveFrom: '2026-01-01', effectiveTo: null }], 'SOA-2026-0007');
    await expect(fitIntoChain(tx, scope, '2026-09-01', null)).rejects.toThrow(/SOA-2026-0007/);
    expect(updates).toEqual([]);
  });
});

describe('addOnSnapshot', () => {
  const base = {
    id: 1, clientId: 2, detachmentId: null, name: 'Contract discount 2026', appliesTo: 'CONFIRMED_HOURS', type: 'DEDUCTION', percent: '7.00',
    effectiveFrom: new Date('2026-12-01T00:00:00Z'), effectiveTo: null, isActive: true, createdAt: new Date(), detachment: null,
  } as unknown as Parameters<typeof addOnSnapshot>[0];

  it('records an add-on rate as the history shows it: plain dates, the percent and the detachment by name', () => {
    expect(addOnSnapshot(base)).toEqual({
      id: 1, clientId: 2, name: 'Contract discount 2026', detachment: 'All detachments', appliesTo: 'CONFIRMED_HOURS', type: 'DEDUCTION',
      percent: '7%', effectiveFrom: '2026-12-01', effectiveTo: null, status: 'Active',
    });
    const moved = { ...base, detachmentId: 4, detachment: { name: 'ANGELES' }, percent: '7.25', isActive: false } as unknown as typeof base;
    expect(addOnSnapshot(moved)).toMatchObject({ detachment: 'ANGELES', percent: '7.25%', status: 'Inactive' });
  });
});
