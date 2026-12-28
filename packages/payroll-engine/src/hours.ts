import { hourCategoryFor, type DayType, type HourCategory } from '@payroll/shared';
import { dec, type Dec } from './money.js';

const DAY = 1440;
/** Night differential window: 22:00 to 06:00. */
const NIGHT_START = 22 * 60;
const NIGHT_END = 30 * 60;

export interface ShiftInput {
  /** Minutes from 00:00 of the work date. */
  start: number;
  /** Minutes from 00:00 of the work date; exceeds 1440 when the shift ends the next day. */
  end: number;
  /** Day type of the work date (holiday calendar + rest day). Applies to the whole shift. */
  dayType: DayType;
  scheduledStart?: number | null;
  scheduledEnd?: number | null;
  /** Hours paid at the regular rate before overtime starts. */
  regularMinutes?: number;
  /**
   * Unpaid break, taken halfway through the regular hours: a 09:00-18:00 shift with a 60-minute
   * break pays 8 hours, 09:00-13:00 and 14:00-18:00. Not taken when the shift ends before it starts.
   */
  breakMinutes?: number;
}

export interface ShiftBreakdown {
  hours: Partial<Record<HourCategory, Dec>>;
  paidMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
}

function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/** Minutes of [from, to) that fall inside the 22:00-06:00 window on any day. */
export function nightMinutes(from: number, to: number): number {
  let total = 0;
  for (let k = -1; k <= 2; k++) {
    total += overlap(from, to, k * DAY + NIGHT_START, k * DAY + NIGHT_END);
  }
  return total;
}

/** "HH:mm" → minutes from midnight. */
export function parseClock(value: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) throw new Error(`Invalid time "${value}"`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`Invalid time "${value}"`);
  return h * 60 + min;
}

/** Normalizes clock times to a shift on the work date; an end at or before the start is the next day. */
export function shiftSpan(timeIn: string, timeOut: string): { start: number; end: number } {
  const start = parseClock(timeIn);
  let end = parseClock(timeOut);
  if (end <= start) end += DAY;
  return { start, end };
}

/**
 * Splits one shift into hour categories (regular/OT × day/night) for its day type.
 * Pay starts at the later of the actual and scheduled start, so lateness is unpaid time
 * rather than a separate deduction. Undertime likewise reduces the paid minutes.
 */
export function breakdownShift(input: ShiftInput): ShiftBreakdown {
  let { start, end } = input;
  const { dayType } = input;
  const regularMinutes = input.regularMinutes ?? 480;
  if (!(end > start)) throw new Error('Shift end must be after start');
  if (end - start > DAY) throw new Error('Shift cannot exceed 24 hours');

  const schedStart = input.scheduledStart ?? null;
  let schedEnd = input.scheduledEnd ?? null;
  if (schedStart !== null && schedEnd !== null && schedEnd <= schedStart) schedEnd += DAY;
  // A time-in more than 12 hours before the scheduled start is a late arrival past midnight on a
  // night shift (scheduled 22:00, in at 00:10), not an early one: it belongs to the next day.
  // Likewise one more than 12 hours after is an early arrival before midnight (scheduled 00:00,
  // in at 23:45 the evening before), not a 23-hour late one.
  if (schedStart !== null && schedStart - start > DAY / 2) {
    start += DAY;
    end += DAY;
  } else if (schedStart !== null && start - schedStart > DAY / 2) {
    start -= DAY;
    end -= DAY;
  }

  const lateMinutes = schedStart !== null ? Math.max(0, start - schedStart) : 0;
  const undertimeMinutes = schedEnd !== null ? Math.max(0, schedEnd - end) : 0;

  const paidStart = schedStart !== null ? Math.max(start, schedStart) : start;
  const paidEnd = end;
  const breakStart = paidStart + Math.floor(regularMinutes / 2);
  const breakEnd = regularMinutes > 0 ? Math.max(breakStart, Math.min(paidEnd, breakStart + (input.breakMinutes ?? 0))) : breakStart;
  const breakTaken = breakEnd - breakStart;
  const paidMinutes = Math.max(0, paidEnd - paidStart - breakTaken);

  const regularEnd = Math.min(paidEnd, paidStart + regularMinutes + breakTaken);
  const segments: Array<[number, number, boolean]> = [
    [paidStart, Math.min(breakStart, regularEnd), false],
    [breakEnd, regularEnd, false],
    [regularEnd, paidEnd, true],
  ];

  const minutes = new Map<HourCategory, number>();
  const add = (cat: HourCategory, m: number) => {
    if (m > 0) minutes.set(cat, (minutes.get(cat) ?? 0) + m);
  };
  for (const [from, to, overtime] of segments) {
    if (to <= from) continue;
    const night = nightMinutes(from, to);
    add(hourCategoryFor(dayType, overtime, false), to - from - night);
    add(hourCategoryFor(dayType, overtime, true), night);
  }

  const hours: Partial<Record<HourCategory, Dec>> = {};
  for (const [cat, m] of minutes) hours[cat] = dec(m).div(60).toDecimalPlaces(2);
  return { hours, paidMinutes, lateMinutes, undertimeMinutes };
}

/** Adds category hours from several shifts. */
export function sumHours(items: ReadonlyArray<Partial<Record<HourCategory, Dec>>>): Partial<Record<HourCategory, Dec>> {
  const out: Partial<Record<HourCategory, Dec>> = {};
  for (const item of items) {
    for (const [cat, h] of Object.entries(item) as Array<[HourCategory, Dec]>) {
      out[cat] = (out[cat] ?? dec(0)).plus(h);
    }
  }
  return out;
}
