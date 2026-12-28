import { describe, expect, it } from 'vitest';
import { breakdownShift, nightMinutes, shiftSpan } from './hours.js';

const asStrings = (h: Record<string, { toFixed(n: number): string }>) =>
  Object.fromEntries(Object.entries(h).map(([k, v]) => [k, v.toFixed(2)]));

describe('shiftSpan', () => {
  it('rolls an overnight end to the next day', () => {
    expect(shiftSpan('19:00', '07:00')).toEqual({ start: 1140, end: 1860 });
    expect(shiftSpan('07:00', '19:00')).toEqual({ start: 420, end: 1140 });
  });

  it('rejects malformed times', () => {
    expect(() => shiftSpan('25:00', '07:00')).toThrow();
  });
});

describe('nightMinutes', () => {
  it('counts the 22:00-06:00 window across midnight', () => {
    expect(nightMinutes(1140, 1860)).toBe(480); // 19:00-07:00
    expect(nightMinutes(0, 420)).toBe(360); // 00:00-07:00
    expect(nightMinutes(420, 1140)).toBe(0); // 07:00-19:00
  });
});

describe('breakdownShift', () => {
  it('splits a 12-hour day shift into 8 regular and 4 OT hours', () => {
    const r = breakdownShift({ ...shiftSpan('07:00', '19:00'), dayType: 'REGULAR' });
    expect(asStrings(r.hours)).toEqual({ RWD: '8.00', RWD_OT: '4.00' });
    expect(r.paidMinutes).toBe(720);
  });

  it('splits a 12-hour night shift into day/night and regular/OT', () => {
    // 19:00-03:00 regular (3h day, 5h night), 03:00-07:00 OT (3h night, 1h day)
    const r = breakdownShift({ ...shiftSpan('19:00', '07:00'), dayType: 'REGULAR' });
    expect(asStrings(r.hours)).toEqual({ RWD: '3.00', RWN: '5.00', RWN_OT: '3.00', RWD_OT: '1.00' });
  });

  it('uses holiday and rest-day categories', () => {
    const r = breakdownShift({ ...shiftSpan('07:00', '19:00'), dayType: 'REGULAR_HOLIDAY' });
    expect(asStrings(r.hours)).toEqual({ RHD: '8.00', RHD_OT: '4.00' });
    const rd = breakdownShift({ ...shiftSpan('07:00', '15:00'), dayType: 'REST_DAY' });
    expect(asStrings(rd.hours)).toEqual({ RD: '8.00' });
  });

  it('does not pay late minutes and reports late/undertime', () => {
    const r = breakdownShift({
      start: 7 * 60 + 15,
      end: 18 * 60 + 30,
      scheduledStart: 7 * 60,
      scheduledEnd: 19 * 60,
      dayType: 'REGULAR',
    });
    expect(r.lateMinutes).toBe(15);
    expect(r.undertimeMinutes).toBe(30);
    expect(asStrings(r.hours)).toEqual({ RWD: '8.00', RWD_OT: '3.25' });
  });

  it('does not pay early arrival before the schedule', () => {
    const r = breakdownShift({ start: 6 * 60 + 30, end: 15 * 60, scheduledStart: 7 * 60, scheduledEnd: 15 * 60, dayType: 'REGULAR' });
    expect(asStrings(r.hours)).toEqual({ RWD: '8.00' });
  });

  it('counts a night shift arrival past midnight as late, not as a missed shift', () => {
    // Scheduled 22:00-06:00, in at 00:10: 130 minutes late, 5h50 paid, all night hours.
    const r = breakdownShift({ ...shiftSpan('00:10', '06:00'), scheduledStart: 22 * 60, scheduledEnd: 6 * 60, dayType: 'REGULAR' });
    expect(r.lateMinutes).toBe(130);
    expect(r.undertimeMinutes).toBe(0);
    expect(asStrings(r.hours)).toEqual({ RWN: '5.83' });
    // Scheduled 18:00-06:00, in at 00:30.
    const n = breakdownShift({ ...shiftSpan('00:30', '06:00'), scheduledStart: 18 * 60, scheduledEnd: 6 * 60, dayType: 'REGULAR' });
    expect(n.lateMinutes).toBe(390);
    expect(asStrings(n.hours)).toEqual({ RWN: '5.50' });
  });

  it('counts an arrival before midnight for a midnight shift as early, not late', () => {
    // Scheduled 00:00-08:00, in at 23:45: not late, and the 15 early minutes are unpaid.
    const r = breakdownShift({ ...shiftSpan('23:45', '08:00'), scheduledStart: 0, scheduledEnd: 8 * 60, dayType: 'REGULAR' });
    expect(r.lateMinutes).toBe(0);
    expect(r.undertimeMinutes).toBe(0);
    expect(r.paidMinutes).toBe(480);
    expect(asStrings(r.hours)).toEqual({ RWN: '6.00', RWD: '2.00' });
  });

  it('leaves an unpaid break out of a shift', () => {
    // 09:00-18:00 with a 1-hour break: 8 regular hours, nothing late or short.
    const office = { scheduledStart: 9 * 60, scheduledEnd: 18 * 60, breakMinutes: 60, dayType: 'REGULAR' as const };
    const r = breakdownShift({ ...shiftSpan('09:00', '18:00'), ...office });
    expect(r.paidMinutes).toBe(480);
    expect(r.undertimeMinutes).toBe(0);
    expect(asStrings(r.hours)).toEqual({ RWD: '8.00' });
    // Staying until 20:00 is 2 hours of OT on top.
    expect(asStrings(breakdownShift({ ...shiftSpan('09:00', '20:00'), ...office }).hours)).toEqual({ RWD: '8.00', RWD_OT: '2.00' });
    // Out at 12:00, before the break: 3 hours, 6 short.
    const half = breakdownShift({ ...shiftSpan('09:00', '12:00'), ...office });
    expect(half.paidMinutes).toBe(180);
    expect(half.undertimeMinutes).toBe(360);
    // Out at 13:30, in the middle of the break: only the half hour of it is taken.
    expect(breakdownShift({ ...shiftSpan('09:00', '13:30'), ...office }).paidMinutes).toBe(240);
  });

  it('keeps recorded RG hours with a break', () => {
    // A DTR Summary day of 8 RG and 2 OT on a 09:00 shift with a break ends at 20:00.
    const r = breakdownShift({ ...shiftSpan('09:00', '20:00'), regularMinutes: 480, breakMinutes: 60, dayType: 'REGULAR' });
    expect(asStrings(r.hours)).toEqual({ RWD: '8.00', RWD_OT: '2.00' });
    // OT only: no regular hours, so no break.
    expect(asStrings(breakdownShift({ ...shiftSpan('09:00', '11:00'), regularMinutes: 0, breakMinutes: 60, dayType: 'REGULAR' }).hours)).toEqual({ RWD_OT: '2.00' });
  });

  it('rejects impossible shifts', () => {
    expect(() => breakdownShift({ start: 600, end: 600, dayType: 'REGULAR' })).toThrow();
    expect(() => breakdownShift({ start: 0, end: 1441, dayType: 'REGULAR' })).toThrow();
  });
});
