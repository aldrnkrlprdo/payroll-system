import { z } from 'zod';

/**
 * Day types used for premium pay. Each hour worked falls in one day type,
 * and is further split into regular/OT and day/night.
 */
export const DayType = z.enum([
  'REGULAR', // regular work day
  'REGULAR_HOLIDAY',
  'REST_DAY_REGULAR_HOLIDAY',
  'SPECIAL_HOLIDAY',
  'SPECIAL_HOLIDAY_REST_DAY',
  'REST_DAY',
]);
export type DayType = z.infer<typeof DayType>;

/**
 * The 24 hour categories used on DTRs, payroll, and client billing.
 * Codes follow the client billing template (RWD, RWD-OT, RWN, ...).
 */
export const HourCategory = z.enum([
  'RWD', 'RWD_OT', 'RWN', 'RWN_OT',
  'RHD', 'RHD_OT', 'RHN', 'RHN_OT',
  'RDRH', 'RDRH_OT', 'RDRHN', 'RDRHN_OT',
  'SHD', 'SHD_OT', 'SHN', 'SHN_OT',
  'SHRD', 'SHRD_OT', 'SHRDN', 'SHRDN_OT',
  'RD', 'RD_OT', 'RDN', 'RDN_OT',
]);
export type HourCategory = z.infer<typeof HourCategory>;

export interface HourCategoryInfo {
  dayType: DayType;
  overtime: boolean;
  night: boolean;
  /** Code as printed on billing statements, e.g. "RWD-OT". */
  label: string;
}

const PREFIX: Record<DayType, string> = {
  REGULAR: 'RW',
  REGULAR_HOLIDAY: 'RH',
  REST_DAY_REGULAR_HOLIDAY: 'RDRH',
  SPECIAL_HOLIDAY: 'SH',
  SPECIAL_HOLIDAY_REST_DAY: 'SHRD',
  REST_DAY: 'RD',
};

/** Day-type prefixes whose day/night suffix is written as "D"/"N" (e.g. RWD, RHN). */
const SUFFIXED: ReadonlySet<DayType> = new Set(['REGULAR', 'REGULAR_HOLIDAY', 'SPECIAL_HOLIDAY']);

export function hourCategoryFor(dayType: DayType, overtime: boolean, night: boolean): HourCategory {
  const prefix = PREFIX[dayType];
  const base = SUFFIXED.has(dayType) ? `${prefix}${night ? 'N' : 'D'}` : night ? `${prefix}N` : prefix;
  return HourCategory.parse(overtime ? `${base}_OT` : base);
}

export const HOUR_CATEGORY_INFO: Record<HourCategory, HourCategoryInfo> = Object.fromEntries(
  DayType.options.flatMap((dayType) =>
    [false, true].flatMap((night) =>
      [false, true].map((overtime) => {
        const code = hourCategoryFor(dayType, overtime, night);
        return [code, { dayType, overtime, night, label: code.replace('_', '-') }];
      }),
    ),
  ),
) as Record<HourCategory, HourCategoryInfo>;

/**
 * Column headings of the client's billing summary, which lists the categories in the same order.
 * Special holidays are headed RD/SH/LHD on a work day and RD-SH/LHD on a rest day; the other
 * headings are the codes.
 */
export const BILLING_SUMMARY_HEADINGS = {
  ...(Object.fromEntries(HourCategory.options.map((c) => [c, HOUR_CATEGORY_INFO[c].label])) as Record<HourCategory, string>),
  SHD: 'RD/SH/LHD',
  SHD_OT: 'RD/SH/LHD-OT',
  SHN: 'RD/SH/LHN',
  SHN_OT: 'RD/SH/LHN-OT',
  SHRD: 'RD-SH/LHD',
  SHRD_OT: 'RD-SH/LHD-OT',
  SHRDN: 'RD-SH/LHN',
  SHRDN_OT: 'RD-SH/LHN-OT',
} satisfies Record<HourCategory, string>;

/** The billing summary's groups of hour columns, over its headings in HourCategory order. */
export const BILLING_SUMMARY_GROUPS: ReadonlyArray<readonly [heading: string, columns: number]> = [
  ['REGULAR WORK DAY', 4],
  ['REGULAR HOLIDAY', 8],
  ['SPECIAL LOCAL HOLIDAY / SPECIAL LOCAL HOLIDAY ON REST DAY', 8],
  ['REST DAY', 4],
];

/**
 * Day type of a work date from the holiday calendar. A guard's rest day counts as a regular day,
 * so the rest-day types are never given. When a date has both a regular and a special holiday,
 * pass REGULAR.
 */
export function dayTypeFor(holiday: 'REGULAR' | 'SPECIAL' | null): DayType {
  if (holiday === 'REGULAR') return 'REGULAR_HOLIDAY';
  if (holiday === 'SPECIAL') return 'SPECIAL_HOLIDAY';
  return 'REGULAR';
}

/** The day type a rest-day type is paid and billed as: the same day as a work day. */
const WORK_DAY_TYPE: Record<DayType, DayType> = {
  REGULAR: 'REGULAR',
  REGULAR_HOLIDAY: 'REGULAR_HOLIDAY',
  REST_DAY_REGULAR_HOLIDAY: 'REGULAR_HOLIDAY',
  SPECIAL_HOLIDAY: 'SPECIAL_HOLIDAY',
  SPECIAL_HOLIDAY_REST_DAY: 'SPECIAL_HOLIDAY',
  REST_DAY: 'REGULAR',
};

/**
 * The category hours are counted in when a rest day is a regular day: RD → RWD, RDRH → RH,
 * SHRD → SH, keeping overtime and night. Other categories are unchanged. Rest-day hours still
 * come in from a client's billing summary and from DTR entered before.
 */
export function workDayCategory(category: HourCategory): HourCategory {
  const info = HOUR_CATEGORY_INFO[category];
  return hourCategoryFor(WORK_DAY_TYPE[info.dayType], info.overtime, info.night);
}

/** Hours with the rest-day categories added into their work-day ones (see workDayCategory). */
export function withoutRestDays<T extends { plus(v: T): T }>(hours: Partial<Record<HourCategory, T>>): Partial<Record<HourCategory, T>> {
  const out: Partial<Record<HourCategory, T>> = {};
  for (const [category, h] of Object.entries(hours) as Array<[HourCategory, T]>) {
    if (!h) continue;
    const to = workDayCategory(category);
    out[to] = out[to] ? out[to]!.plus(h) : h;
  }
  return out;
}

export const DAY_TYPE_LABELS: Record<DayType, string> = {
  REGULAR: 'Regular day',
  REGULAR_HOLIDAY: 'Regular holiday',
  REST_DAY_REGULAR_HOLIDAY: 'Regular holiday on rest day',
  SPECIAL_HOLIDAY: 'Special holiday',
  SPECIAL_HOLIDAY_REST_DAY: 'Special holiday on rest day',
  REST_DAY: 'Rest day',
};

/** Plain-language name of an hour category, e.g. RWN_OT → "Regular day, night, overtime". */
export function hourCategoryName(category: HourCategory): string {
  const info = HOUR_CATEGORY_INFO[category];
  return [DAY_TYPE_LABELS[info.dayType], info.night && 'night', info.overtime && 'overtime'].filter(Boolean).join(', ');
}
