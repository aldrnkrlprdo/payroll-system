import { describe, expect, it } from 'vitest';
import { AddOnRateInput, AddOnRateUpdateInput } from './clients.js';

const base = { name: 'Contract discount 2026', appliesTo: 'CONFIRMED_HOURS', type: 'DEDUCTION', effectiveFrom: '2026-01-01' };

describe('AddOnRateInput', () => {
  it('accepts 7 and 7.25 percent, defaults to active', () => {
    expect(AddOnRateInput.parse({ ...base, percent: '7' }).isActive).toBe(true);
    expect(AddOnRateInput.safeParse({ ...base, percent: '7.25' }).success).toBe(true);
    expect(AddOnRateInput.safeParse({ ...base, percent: '100' }).success).toBe(true);
  });

  it('rejects 0, above 100, 3 decimals, negatives and a blank name', () => {
    for (const percent of ['0', '100.01', '7.125', '-7']) expect(AddOnRateInput.safeParse({ ...base, percent }).success).toBe(false);
    expect(AddOnRateInput.safeParse({ ...base, percent: '7', name: ' ' }).success).toBe(false);
  });

  it('lets an edit change the detachment but not what it applies to', () => {
    const v = AddOnRateUpdateInput.parse({ ...base, percent: '7', detachmentId: 4 });
    expect(v.detachmentId).toBe(4);
    expect('appliesTo' in v).toBe(false);
  });
});
