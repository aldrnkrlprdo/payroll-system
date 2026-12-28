import { canOpen, DecisionInput, leaveDaysInRange, leaveRowCode, scopeEmpty } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { getSettings } from '../../shared/settings.js';
import { forbidden, HttpError, unauthorized } from '../../core/http/index.js';
import { requireDtr, scopeOf, withinScope } from '../dtr/dtr.scope.js';
import { isoDate, toDate } from '../../shared/format.js';
import { assertLeaveEditable } from './leave.service.js';
import { fullName } from '../employees/employees.service.js';
import { isOwnEntry, assertNotOwnEntries, type Decider } from '../../shared/own-entry.js';

// Leave filed on DTR Entry: the list DTR Review shows, its approval there, and the Leave Summary.
// Paid leave is added by the payroll run.

const Id = z.coerce.number().int().positive();
const LeaveQuery = z.object({
  employeeId: Id.optional(),
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  /** Comma-separated: the leave of employees assigned to these detachments during from–to (DTR Review). */
  detachmentIds: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((x) => Id.parse(x)) : undefined)),
  /** For DTR Review: only the leave of the detachments the user reviews. */
  review: z.stringbool().optional(),
});

const INACTIVE = ['RESIGNED', 'RETIRED', 'TERMINATED'] as const;

const Year = z.coerce.number().int().min(2000).max(2100);
const SummaryQuery = z.object({ year: Year });
const round2 = (n: number) => Math.round(n * 100) / 100;
const leaveInclude = {
  employee: { select: { lastName: true, firstName: true, middleName: true, suffix: true, employeeNo: true, position: { select: { name: true } } } },
  import: { select: { uploadedBy: true } },
} satisfies Prisma.LeaveRecordInclude;

function serializeLeave(l: Prisma.LeaveRecordGetPayload<{ include: typeof leaveInclude }>, user: Decider) {
  return {
    id: l.id,
    employeeId: l.employeeId,
    employeeNo: l.employee.employeeNo,
    employeeName: fullName(l.employee),
    position: l.employee.position.name,
    type: l.type,
    code: l.code,
    startDate: isoDate(l.startDate),
    endDate: isoDate(l.endDate),
    days: l.days.toFixed(2),
    hours: l.hours?.toFixed(2) ?? null,
    isPaid: l.isPaid,
    status: l.status,
    remarks: l.remarks,
    createdAt: l.createdAt,
    /** The viewer's own data entry, which they can't approve. */
    own: isOwnEntry(l, user),
  };
}

export const attendanceRoutes: FastifyPluginAsync = async (app) => {
  // The Leave Summary page's roles see everyone's leave; DTR Review (review=true) shows only the
  // leave of the employees of the detachments the user reviews.
  const canSummary: preHandlerAsyncHookHandler = async (req) => {
    if (!req.user) throw unauthorized();
    if (!canOpen(req.user!.role, 'leaveSummary')) throw forbidden();
  };
  const canView: preHandlerAsyncHookHandler = async (req) => {
    if (!req.user) throw unauthorized();
    if (!canOpen(req.user!.role, 'leaveSummary') && scopeEmpty(await scopeOf(req, 'review'))) throw forbidden();
  };

  // ─── Leave ────────────────────────────────────────────────────────────────

  app.get('/leave', { preHandler: canView }, async (req) => {
    const parsed = LeaveQuery.parse(req.query);
    const q =
      parsed.review || !canOpen(req.user!.role, 'leaveSummary')
        ? { ...parsed, detachmentIds: withinScope(await scopeOf(req, 'review'), parsed.detachmentIds) }
        : parsed;
    const leave = await prisma.leaveRecord.findMany({
      where: {
        // Leave filed on DTR Entry shows once it is submitted for approval.
        draft: false,
        employeeId: q.employeeId,
        status: q.status,
        ...(q.detachmentIds
          ? {
              employee: {
                assignments: {
                  some: {
                    detachmentId: { in: q.detachmentIds },
                    ...(q.to ? { startDate: { lte: toDate(q.to)! } } : {}),
                    ...(q.from ? { OR: [{ endDate: null }, { endDate: { gte: toDate(q.from)! } }] } : {}),
                  },
                },
              },
            }
          : {}),
        ...(q.from ? { endDate: { gte: toDate(q.from)! } } : {}),
        ...(q.to ? { startDate: { lte: toDate(q.to)! } } : {}),
      },
      include: leaveInclude,
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
      take: 500,
    });
    return leave.map((l) => serializeLeave(l, req.user!));
  });

  // Every employee's leave for a year: approved days per leave code (Settings → Leave codes), paid
  // and unpaid days, what is filed and not yet approved, and the head office VL and SL credits left.
  // Lists the employees who aren't resigned, retired or terminated, and anyone with leave that year.
  app.get('/leave/summary', { preHandler: canSummary }, async (req) => {
    const q = SummaryQuery.parse(req.query);
    const yearStart = `${q.year}-01-01`;
    const yearEnd = `${q.year}-12-31`;
    const [{ payroll, leaveCodes }, leave] = await Promise.all([
      getSettings(prisma),
      prisma.leaveRecord.findMany({
        where: { draft: false, status: { in: ['APPROVED', 'PENDING'] }, startDate: { lte: toDate(yearEnd)! }, endDate: { gte: toDate(yearStart)! } },
      }),
    ]);
    const employees = await prisma.employee.findMany({
      where: { OR: [{ status: { notIn: [...INACTIVE] } }, { id: { in: [...new Set(leave.map((l) => l.employeeId))] } }] },
      select: { id: true, employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true, group: true, status: true, vlCredits: true, slCredits: true },
    });
    type Bucket = { approved: number; pending: number };
    const rows = employees.map((e) => {
      const mine = leave.filter((l) => l.employeeId === e.id);
      const inYear = (l: (typeof leave)[number]) => leaveDaysInRange({ startDate: isoDate(l.startDate)!, endDate: isoDate(l.endDate)!, days: Number(l.days) }, yearStart, yearEnd);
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
        const code = leaveRowCode(l, leaveCodes);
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
        vacation: credit('VACATION', e.vlCredits, payroll.vlCreditsPerYear),
        sick: credit('SICK', e.slCredits, payroll.slCreditsPerYear),
        byCode: Object.fromEntries(Object.entries(byCode).map(([k, v]) => [k, round2(v)])),
        approved: round2(paid + unpaid),
        paid: round2(paid),
        unpaid: round2(unpaid),
        pending: round2(pending),
      };
    });
    // The leave codes in Settings, then any other code the year's leave was filed under.
    const codes = [...leaveCodes.map((c) => ({ code: c.code, name: c.name, type: c.type }))];
    for (const r of rows) for (const code of Object.keys(r.byCode)) if (!codes.some((c) => c.code === code)) codes.push({ code, name: code, type: 'OTHER' });
    return { year: q.year, codes, rows };
  });

  app.post('/leave/decide', { preHandler: requireDtr('review') }, async (req) => {
    const input = DecisionInput.parse(req.body);
    const scope = await scopeOf(req, 'review');
    return prisma.$transaction(async (tx) => {
      const rows = await tx.leaveRecord.findMany({ where: { id: { in: input.ids }, draft: false }, include: { import: { select: { uploadedBy: true } } } });
      if (scope !== 'ALL') {
        // Only the leave of an employee assigned during it to a detachment the user reviews.
        for (const r of rows) {
          const assigned = await tx.employeeAssignment.count({
            where: { employeeId: r.employeeId, detachmentId: { in: scope }, startDate: { lte: r.endDate }, OR: [{ endDate: null }, { endDate: { gte: r.startDate } }] },
          });
          if (!assigned) throw new HttpError(403, "Some of this leave is of an employee outside the detachments you're assigned to approve.");
        }
      }
      assertNotOwnEntries(rows, req.user!, 'leave');
      for (const r of rows) await assertLeaveEditable(tx, isoDate(r.startDate)!, isoDate(r.endDate)!);
      const decided = input.decision !== 'PENDING';
      const result = await tx.leaveRecord.updateMany({
        where: { id: { in: input.ids }, draft: false },
        data: {
          status: input.decision,
          approvedBy: decided ? req.user!.id : null,
          ...(input.remarks !== undefined ? { remarks: input.remarks || null } : {}),
        },
      });
      await audit(tx, req, { action: `leave.${input.decision.toLowerCase()}`, entity: 'leave_record', after: { ids: input.ids, remarks: input.remarks } });
      return { updated: result.count };
    });
  });
};
