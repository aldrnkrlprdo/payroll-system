import { describe, expect, it } from 'vitest';
import { agingBucket, collectionStatus, daysPastDue, PaymentInput } from './billing.js';

describe('aging', () => {
  it('counts days past the due date', () => {
    expect(daysPastDue('2026-10-15', '2026-10-15')).toBe(0);
    expect(daysPastDue('2026-10-15', '2026-11-14')).toBe(30);
    expect(daysPastDue('2026-10-15', '2026-10-01')).toBe(-14);
  });

  it('puts days into buckets', () => {
    expect([0, 1, 30, 31, 60, 61, 90, 91].map(agingBucket)).toEqual([
      'CURRENT', 'D1_30', 'D1_30', 'D31_60', 'D31_60', 'D61_90', 'D61_90', 'D90_PLUS',
    ]);
  });

  it('derives the collection status', () => {
    expect(collectionStatus(10000, 10000, 40)).toBe('PAID');
    expect(collectionStatus(10000, 2500, 5)).toBe('OVERDUE');
    expect(collectionStatus(10000, 2500, 0)).toBe('PARTIAL');
    expect(collectionStatus(10000, 0, -3)).toBe('UNPAID');
  });
});

describe('PaymentInput', () => {
  const base = { detachmentId: 1, receivedDate: '2026-10-20', amount: '1000.00', method: 'CHECK' as const };

  it('accepts partial application of a payment', () => {
    expect(PaymentInput.safeParse({ ...base, allocations: [{ statementId: 1, amount: '600.00' }] }).success).toBe(true);
  });

  it('rejects applying more than was received', () => {
    const r = PaymentInput.safeParse({ ...base, allocations: [{ statementId: 1, amount: '600.00' }, { statementId: 2, amount: '400.01' }] });
    expect(r.success).toBe(false);
  });
});
