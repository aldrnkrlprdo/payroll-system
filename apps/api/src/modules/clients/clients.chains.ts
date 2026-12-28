import type { ClientAddOnRate, ClientBillingRate, Prisma } from '@prisma/client';
import { withinDates, type AffectedDates } from '../../shared/effective-dating.js';
import { dayBefore, isoDate, toDate } from '../../shared/format.js';
import { badRequest, conflict } from '../../core/http/index.js';

// Effective-dated client rates: which rows follow one another, and what an issued statement locks.

/**
 * An add-on rate as its history shows it: dates without a time, the percent with its sign, and the
 * detachment by name. `clientId` puts it in the client's history.
 */
export function addOnSnapshot(r: ClientAddOnRate & { detachment: { name: string } | null }) {
  return {
    id: r.id,
    clientId: r.clientId,
    name: r.name,
    detachment: r.detachment?.name ?? 'All detachments',
    appliesTo: r.appliesTo,
    type: r.type,
    percent: `${Number(r.percent)}%`,
    effectiveFrom: isoDate(r.effectiveFrom),
    effectiveTo: isoDate(r.effectiveTo),
    status: r.isActive ? 'Active' : 'Inactive',
  };
}

/** The add-on rates that follow one another: same client, detachment and field. */
export const addOnScope = (r: Pick<ClientAddOnRate, 'clientId' | 'detachmentId' | 'appliesTo'>) => ({ clientId: r.clientId, detachmentId: r.detachmentId, appliesTo: r.appliesTo });

/**
 * Fits an add-on rate starting on `effectiveFrom` into a chain: ends the row before it the day before,
 * and returns its own end, the day before the row after it (null when none). `ownId` is left out.
 * Refused when that would shorten a row an issued statement used.
 */
export async function fitIntoChain(
  tx: Prisma.TransactionClient,
  scope: Pick<ClientAddOnRate, 'clientId' | 'detachmentId' | 'appliesTo'>,
  effectiveFrom: string,
  ownId: number | null,
): Promise<Date | null> {
  const rows = (await tx.clientAddOnRate.findMany({ where: { ...addOnScope(scope), ...(ownId ? { id: { not: ownId } } : {}) } })).sort(
    (a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime(),
  );
  const issue = (message: string) => badRequest(message, [{ path: 'effectiveFrom', message }]);
  if (rows.some((r) => isoDate(r.effectiveFrom) === effectiveFrom)) throw issue(`An add-on rate for this detachment and field already starts on ${effectiveFrom}`);
  const prev = rows.filter((r) => isoDate(r.effectiveFrom)! < effectiveFrom).at(-1);
  const next = rows.find((r) => isoDate(r.effectiveFrom)! > effectiveFrom);
  if (prev && (!prev.effectiveTo || isoDate(prev.effectiveTo)! >= effectiveFrom)) {
    // The dates the add-on before it gives up: refused when an issued statement used it then.
    await assertNotIssued(tx, scope, { from: toDate(effectiveFrom)!, to: prev.effectiveTo }, 'add-on rate');
    await tx.clientAddOnRate.update({ where: { id: prev.id }, data: { effectiveTo: toDate(dayBefore(effectiveFrom)) } });
  }
  return next ? toDate(dayBefore(isoDate(next.effectiveFrom)!)) : null;
}

/** Refuses a correction of a rate that an issued statement was billed at (rates are taken on the cut-off's last day). */
export async function assertNotIssued(
  tx: Prisma.TransactionClient,
  rate: Pick<ClientBillingRate, 'clientId' | 'detachmentId'>,
  dates: AffectedDates,
  label: 'rate' | 'add-on rate',
) {
  const issued = await tx.billingStatement.findFirst({
    where: { clientId: rate.clientId, status: 'ISSUED', ...(rate.detachmentId ? { detachmentId: rate.detachmentId } : {}), period: { endDate: withinDates(dates) } },
    select: { statementNo: true },
  });
  if (issued) {
    throw conflict(
      label === 'rate'
        ? `Statement ${issued.statementNo} was issued at this rate, so it can't change. Add a new rate instead.`
        : `Statement ${issued.statementNo} was issued with this add-on rate, so only its name and status can change. Add a new one or mark it inactive instead.`,
    );
  }
}
