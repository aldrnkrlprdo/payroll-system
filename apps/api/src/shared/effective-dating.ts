import { dayBefore, isoDate, toDate } from './format.js';
import { badRequest, notFound } from '../core/http/index.js';

// Corrections to effective-dated rows, where each row ends the day before the next one starts.
// Moving a row's start moves the end of the row before it; deleting a row extends the row
// before it over the deleted one's dates.

export interface DatedRow {
  id: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
}

/** The dates a correction changes the rate of; `to` is null while the row is current. */
export interface AffectedDates {
  from: Date;
  to: Date | null;
}

interface ChainChange<T extends DatedRow> {
  /** e.g. "PhilHealth rate", for messages. */
  label: string;
  /** The rows that follow one another, e.g. the minimum wages of one area. */
  chain: readonly T[];
  id: number;
  /** Refuses the change when something final depends on the affected dates. */
  guard: (dates: AffectedDates) => Promise<void>;
  setEnd: (id: number, effectiveTo: Date | null) => Promise<unknown>;
}

function neighbours<T extends DatedRow>(chain: readonly T[], id: number): { prev: T | null; next: T | null } {
  const sorted = [...chain].sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime());
  const i = sorted.findIndex((r) => r.id === id);
  return { prev: sorted[i - 1] ?? null, next: sorted[i + 1] ?? null };
}

function find<T extends DatedRow>({ label, chain, id }: ChainChange<T>): T {
  const row = chain.find((r) => r.id === id);
  if (!row) throw notFound(label.charAt(0).toUpperCase() + label.slice(1));
  return row;
}

/**
 * Checks a correction of a row's values and start date, and moves the end of the row before it.
 * The caller then updates the row itself. Returns the row as it was.
 */
export async function editInChain<T extends DatedRow>(change: ChainChange<T>, effectiveFrom: string): Promise<T> {
  const before = find(change);
  const oldFrom = isoDate(before.effectiveFrom)!;
  await change.guard({ from: toDate(effectiveFrom < oldFrom ? effectiveFrom : oldFrom)!, to: before.effectiveTo });

  const { prev, next } = neighbours(change.chain, change.id);
  const prevFrom = isoDate(prev?.effectiveFrom);
  const nextFrom = isoDate(next?.effectiveFrom);
  const issue = (message: string) => badRequest(message, [{ path: 'effectiveFrom', message }]);
  if (prevFrom && effectiveFrom <= prevFrom) throw issue(`The ${change.label} must start after the one before it (${prevFrom})`);
  if (nextFrom && effectiveFrom >= nextFrom) throw issue(`The ${change.label} must start before the one after it (${nextFrom})`);

  if (prev && effectiveFrom !== oldFrom) await change.setEnd(prev.id, toDate(dayBefore(effectiveFrom)));
  return before;
}

/** Checks a deletion and extends the row before it over the deleted row's dates. The caller then deletes the row. */
export async function deleteFromChain<T extends DatedRow>(change: ChainChange<T>): Promise<T> {
  const before = find(change);
  await change.guard({ from: before.effectiveFrom, to: before.effectiveTo });
  const { prev } = neighbours(change.chain, change.id);
  if (prev) await change.setEnd(prev.id, before.effectiveTo);
  return before;
}

/** A Prisma date filter for the affected dates. */
export const withinDates = (dates: AffectedDates) => ({ gte: dates.from, ...(dates.to ? { lte: dates.to } : {}) });
