import { leaveDaysInRange, leaveRowCode, type LeaveCodeSetting } from '@payroll/shared';
import type { LeaveRecord, Prisma } from '@prisma/client';
import { isoDate } from '../../shared/format.js';
import { fullName } from '../employees/employees.service.js';
import type { SummaryEmployee } from './attendance.repository.js';

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface SummaryPolicy {
  leaveCodes: readonly LeaveCodeSetting[];
  vlCreditsPerYear: number;
  slCreditsPerYear: number;
}

/**
 * Every employee's leave for a year: approved days per leave code, paid and unpaid days, what is
 * filed and not yet approved, and the head office VL and SL credits left.
 */
export function leaveSummary(year: number, employees: readonly SummaryEmployee[], leave: readonly LeaveRecord[], policy: SummaryPolicy) {
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  type Bucket = { approved: number; pending: number };
  const rows = employees.map((e) => {
    const mine = leave.filter((l) => l.employeeId === e.id);
    const inYear = (l: LeaveRecord) => leaveDaysInRange({ startDate: isoDate(l.startDate)!, endDate: isoDate(l.endDate)!, days: Number(l.days) }, yearStart, yearEnd);
    const byCode: Record<string, number> = {};
    const byType: Record<string, Bucket> = {};
    let paid = 0;
    let unpaid = 0;
    let pending = 0;
    for (const l of mine) {
      const days = inYear(l);
      const t = (byType[l.type] ??= { approved: 0, pending: 0 });
      if (l.status === 'PENDING') {
        t.pending += days;
        pending += days;
        continue;
      }
      t.approved += days;
      const code = leaveRowCode(l, policy.leaveCodes);
      byCode[code] = (byCode[code] ?? 0) + days;
      if (l.isPaid) paid += days;
      else unpaid += days;
    }
    const credit = (type: 'VACATION' | 'SICK', own: Prisma.Decimal | null, setting: number) => {
      const used = round2(byType[type]?.approved ?? 0);
      // Guards have no credits: their sick and vacation leave is no work, no pay.
      const credits = e.group === 'HEAD_OFFICE' ? (own ? Number(own) : setting) : null;
      return { credits, used, pending: round2(byType[type]?.pending ?? 0), left: credits === null ? null : Math.max(0, round2(credits - used)) };
    };
    return {
      employeeId: e.id,
      employeeNo: e.employeeNo,
      employeeName: fullName(e),
      group: e.group,
      status: e.status,
      vacation: credit('VACATION', e.vlCredits, policy.vlCreditsPerYear),
      sick: credit('SICK', e.slCredits, policy.slCreditsPerYear),
      byCode: Object.fromEntries(Object.entries(byCode).map(([k, v]) => [k, round2(v)])),
      approved: round2(paid + unpaid),
      paid: round2(paid),
      unpaid: round2(unpaid),
      pending: round2(pending),
    };
  });
  // The leave codes in Settings, then any other code the year's leave was filed under.
  const codes = [...policy.leaveCodes.map((c) => ({ code: c.code, name: c.name, type: c.type }))];
  for (const r of rows) for (const code of Object.keys(r.byCode)) if (!codes.some((c) => c.code === code)) codes.push({ code, name: code, type: 'OTHER' });
  return { year, codes, rows };
}
