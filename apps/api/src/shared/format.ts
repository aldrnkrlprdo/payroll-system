import type { Prisma } from '@prisma/client';

/** Date column (@db.Date) → "YYYY-MM-DD". */
export function isoDate(d: Date | null | undefined): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

/** "YYYY-MM-DD" → Date at UTC midnight, for @db.Date columns. */
export function toDate(iso: string | null | undefined): Date | null {
  return iso ? new Date(`${iso}T00:00:00Z`) : null;
}

/** Decimal column → fixed 2-decimal string. */
export function money(d: Prisma.Decimal | null | undefined): string | null {
  return d === null || d === undefined ? null : d.toFixed(2);
}

/** Today's date in the Philippines as "YYYY-MM-DD". */
export function todayManila(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
}

/** The day before an ISO date. */
export function dayBefore(iso: string): string {
  const d = toDate(iso)!;
  d.setUTCDate(d.getUTCDate() - 1);
  return isoDate(d)!;
}
