import { agingBucket, AgingBucket, collectionStatus, daysPastDue } from '@payroll/shared';
import { serializeStatement, type StatementRow } from '../billing/billing.serialize.js';

// Collection status and aging of issued statements, as of a date. Pure: no database access.

const cents = (v: { toString(): string }) => Math.round(Number(v.toString()) * 100);

/** A statement with its balance, days past due, aging bucket and collection status as of a date. */
export function receivable(s: StatementRow, asOf: string) {
  const base = serializeStatement(s);
  const days = daysPastDue(base.dueDate!, asOf);
  const status = collectionStatus(cents(s.totalAmount), cents(base.paid), days);
  return { ...base, daysPastDue: Math.max(0, days), bucket: status === 'PAID' ? null : agingBucket(days), collectionStatus: status };
}

export type Receivable = ReturnType<typeof receivable>;

/**
 * Outstanding balances per detachment (store) and aging bucket, by client then detachment, with each
 * open statement (SOA) of the detachment, oldest due first. A statement without a detachment counts
 * under its client alone.
 */
export function agingByDetachment(rows: readonly Receivable[]) {
  type Soa = { id: number; statementNo: string | null; period: string; dueDate: string | null; daysPastDue: number; bucket: AgingBucket; balance: string };
  type Row = { clientId: number; code: string; name: string; detachmentId: number | null; detachment: string | null; buckets: Record<AgingBucket, number>; total: number; statements: Soa[] };
  const groups = new Map<string, Row>();
  for (const r of rows) {
    if (!r.bucket) continue;
    const key = `${r.client.id}:${r.detachment?.id ?? ''}`;
    const g = groups.get(key) ?? {
      clientId: r.client.id,
      code: r.client.code,
      name: r.client.name,
      detachmentId: r.detachment?.id ?? null,
      detachment: r.detachment?.name ?? null,
      buckets: Object.fromEntries(AgingBucket.options.map((b) => [b, 0])) as Record<AgingBucket, number>,
      total: 0,
      statements: [],
    };
    const bal = cents(r.balance);
    g.buckets[r.bucket] += bal;
    g.total += bal;
    g.statements.push({ id: r.id, statementNo: r.statementNo, period: r.period.code, dueDate: r.dueDate, daysPastDue: r.daysPastDue, bucket: r.bucket, balance: r.balance });
    groups.set(key, g);
  }
  const fmt = (v: number) => (v / 100).toFixed(2);
  return [...groups.values()]
    .sort((x, y) => x.name.localeCompare(y.name) || (x.detachment ?? '').localeCompare(y.detachment ?? ''))
    .map((g) => ({
      ...g,
      buckets: Object.fromEntries(Object.entries(g.buckets).map(([k, v]) => [k, fmt(v)])) as Record<AgingBucket, string>,
      total: fmt(g.total),
    }));
}
