import { HOLIDAY_TYPE_LABELS, type HolidayType } from '@payroll/shared';
import { displayDate } from '../../lib/reference';

// The calendar parts of the Timesheet, shared by the review view and the editor.

/** A holiday in the cut-off; a local one lists the detachments that observe it. */
export interface Holiday {
  date: string;
  name: string;
  type: HolidayType;
  detachmentIds: number[];
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const monthName = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

/** The days grouped by month, for the month headings over them: a cut-off can run into the next month. */
export function byMonth(days: string[]): Array<[string, number]> {
  const months: Array<[string, number]> = [];
  for (const d of days) {
    const last = months.at(-1);
    if (last && last[0] === monthName(d)) last[1]++;
    else months.push([monthName(d), 1]);
  }
  return months;
}

export function* periodDays(from: string, to: string) {
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) yield new Date(t).toISOString().slice(0, 10);
}

export const headCell = { background: 'var(--mantine-color-gray-1)', fontWeight: 700 } as const;
export const shiftCell = { background: 'var(--mantine-color-blue-0)' } as const;
const weekendCell = { background: 'var(--mantine-color-gray-2)' } as const;
const holidayCell = { background: 'var(--mantine-color-red-1)' } as const;

/**
 * How a day's column is marked for an employee's branches: red on a holiday (national, or local at
 * one of the branches), gray on a weekend; its title names the day and any holiday.
 */
export function dayMarks(holidays: readonly Holiday[], detachmentIds: ReadonlySet<number>) {
  const holidayOn = (d: string) => holidays.filter((h) => h.date === d && (h.detachmentIds.length === 0 || h.detachmentIds.some((id) => detachmentIds.has(id))));
  return {
    style: (d: string) => (holidayOn(d).length ? holidayCell : weekday(d) === 0 || weekday(d) === 6 ? weekendCell : undefined),
    title: (d: string) =>
      [`${WEEKDAYS[weekday(d)]}, ${displayDate(d)}`, ...holidayOn(d).map((h) => `${h.name} (${HOLIDAY_TYPE_LABELS[h.type].toLowerCase()})`)].join('\n'),
  };
}
