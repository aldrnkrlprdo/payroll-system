import type { HourCategory } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { isoDate } from '../../shared/format.js';
import { entryHours, loadHolidays } from './dtr.validation.js';

/**
 * Recomputes the day type, lateness and hours of the shifts that match, from their times and the
 * holiday calendar as it is now: a holiday added, changed or removed after a shift was saved is
 * paid right. Approvals are kept, as only the calendar can change the result. Cut-off totals (Zen
 * Hours) are kept as entered: they have no times to recompute from.
 */
export async function recalculateEntries(tx: Prisma.TransactionClient, where: Prisma.DtrEntryWhereInput): Promise<{ entries: number; changed: number }> {
  const entries = await tx.dtrEntry.findMany({ where: { ...where, timeIn: { not: null }, timeOut: { not: null } } });
  if (!entries.length) return { entries: 0, changed: 0 };
  // Each detachment's holidays over the dates of its shifts (and the day after, for night shifts).
  const spans = new Map<number, { from: string; to: string }>();
  for (const e of entries) {
    const date = isoDate(e.workDate)!;
    const s = spans.get(e.detachmentId);
    spans.set(e.detachmentId, { from: !s || date < s.from ? date : s.from, to: !s || date > s.to ? date : s.to });
  }
  const holidays = new Map<number, Map<string, 'REGULAR' | 'SPECIAL'>>();
  for (const [detachmentId, { from, to }] of spans) {
    const next = isoDate(new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000))!;
    holidays.set(detachmentId, await loadHolidays(tx, detachmentId, from, next));
  }
  let changed = 0;
  for (const e of entries) {
    const calc = entryHours(
      {
        workDate: isoDate(e.workDate)!,
        timeIn: e.timeIn!,
        timeOut: e.timeOut!,
        scheduledIn: e.scheduledIn,
        scheduledOut: e.scheduledOut,
        isRestDay: e.isRestDay,
        regularMinutes: e.regularMinutes,
        breakMinutes: e.breakMinutes,
      },
      holidays.get(e.detachmentId)!,
    );
    if (calc.dayType === e.dayType && calc.lateMinutes === e.lateMinutes && calc.undertimeMinutes === e.undertimeMinutes) continue;
    await tx.dtrEntry.update({ where: { id: e.id }, data: { dayType: calc.dayType, lateMinutes: calc.lateMinutes, undertimeMinutes: calc.undertimeMinutes } });
    await tx.dtrEntryHours.deleteMany({ where: { entryId: e.id } });
    await tx.dtrEntryHours.createMany({
      data: Object.entries(calc.hours).map(([category, h]) => ({ entryId: e.id, category: category as HourCategory, hours: h.toFixed(2) })),
    });
    changed++;
  }
  return { entries: entries.length, changed };
}
