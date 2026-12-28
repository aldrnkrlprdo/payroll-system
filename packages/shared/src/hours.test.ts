import { describe, expect, it } from 'vitest';
import { dayTypeFor, HOUR_CATEGORY_INFO, HourCategory, hourCategoryFor, withoutRestDays, workDayCategory } from './hours.js';

describe('hour categories', () => {
  it('maps every category to unique metadata', () => {
    expect(Object.keys(HOUR_CATEGORY_INFO).sort()).toEqual([...HourCategory.options].sort());
  });

  it('builds codes that match the billing template', () => {
    expect(hourCategoryFor('REGULAR', false, false)).toBe('RWD');
    expect(hourCategoryFor('REGULAR', true, true)).toBe('RWN_OT');
    expect(hourCategoryFor('REST_DAY_REGULAR_HOLIDAY', false, true)).toBe('RDRHN');
    expect(hourCategoryFor('SPECIAL_HOLIDAY_REST_DAY', true, false)).toBe('SHRD_OT');
    expect(hourCategoryFor('REST_DAY', true, true)).toBe('RDN_OT');
    expect(HOUR_CATEGORY_INFO.RHD_OT.label).toBe('RHD-OT');
  });
});

describe('dayTypeFor', () => {
  it('takes the day type from the holiday calendar alone', () => {
    expect(dayTypeFor(null)).toBe('REGULAR');
    expect(dayTypeFor('REGULAR')).toBe('REGULAR_HOLIDAY');
    expect(dayTypeFor('SPECIAL')).toBe('SPECIAL_HOLIDAY');
  });
});

describe('rest days as regular days', () => {
  it('counts rest-day hours in the same day as a work day', () => {
    expect(workDayCategory('RD')).toBe('RWD');
    expect(workDayCategory('RDN_OT')).toBe('RWN_OT');
    expect(workDayCategory('RDRHN')).toBe('RHN');
    expect(workDayCategory('SHRD_OT')).toBe('SHD_OT');
    expect(workDayCategory('RHD')).toBe('RHD');
  });

  it('adds rest-day hours into the work-day ones', () => {
    class Num {
      constructor(readonly v: number) {}
      plus(o: Num) {
        return new Num(this.v + o.v);
      }
    }
    const num = (v: number) => new Num(v);
    const out = withoutRestDays({ RWD: num(8), RD: num(4), SHRD: num(2) });
    expect(Object.fromEntries(Object.entries(out).map(([c, h]) => [c, h!.v]))).toEqual({ RWD: 12, SHD: 2 });
  });
});
