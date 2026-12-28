import { EmploymentStatus } from '@payroll/shared';
import type { PayrollPeriod, Prisma } from '@prisma/client';
import { z } from 'zod';
import type { Db } from '../../infrastructure/database/prisma.js';
import { badRequest, notFound } from '../../core/http/index.js';

// The filters the Reports dashboard and its exports share: a range of cut-offs or a year, a client,
// a detachment, and an employment status. The same filters give the same numbers on screen and in Excel.

const Id = z.coerce.number().int().positive();

export const ReportFilterQuery = z.object({
  /** First and last cut-off of the range, in either order. Ignored when `year` is given. */
  fromPeriodId: Id.optional(),
  toPeriodId: Id.optional(),
  /** Every cut-off of the calendar year, e.g. 2026-01-A to 2026-12-B. */
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  clientId: Id.optional(),
  detachmentId: Id.optional(),
  /** Employment status: applies to headcount and the employee list, not to pay already computed. */
  status: EmploymentStatus.optional(),
});
export type ReportFilter = z.infer<typeof ReportFilterQuery>;

/** The cut-offs a filter covers, oldest first. */
export async function resolvePeriods(db: Db, f: ReportFilter): Promise<PayrollPeriod[]> {
  if (f.year) {
    return db.payrollPeriod.findMany({ where: { code: { startsWith: `${f.year}-` } }, orderBy: { startDate: 'asc' } });
  }
  const ids = [f.fromPeriodId, f.toPeriodId].filter((v): v is number => v !== undefined);
  if (!ids.length) throw badRequest('Choose the cut-offs or a year');
  const ends = await db.payrollPeriod.findMany({ where: { id: { in: ids } } });
  if (ends.length !== new Set(ids).size) throw notFound('Payroll period');
  const starts = ends.map((p) => p.startDate.getTime());
  return db.payrollPeriod.findMany({
    where: { startDate: { gte: new Date(Math.min(...starts)), lte: new Date(Math.max(...starts)) } },
    orderBy: { startDate: 'asc' },
  });
}

/** How a filter's range reads in a report title, e.g. "Year 2026" or "2026-08-A to 2026-10-B". */
export function rangeLabel(f: ReportFilter, periods: PayrollPeriod[]): string {
  if (f.year) return `Year ${f.year}`;
  if (!periods.length) return 'No cut-offs';
  return periods.length === 1 ? periods[0]!.code : `${periods[0]!.code} to ${periods.at(-1)!.code}`;
}

/** The run used for a period in reports: the final one, else the latest draft. */
export async function reportRun(db: Db, periodId: number) {
  return db.payrollRun.findFirst({ where: { periodId }, orderBy: [{ status: 'desc' }, { computedAt: 'desc' }] });
}

/** Payroll lines limited to a client or detachment (by the detachment the line was paid under). */
export function lineScope(f: Pick<ReportFilter, 'clientId' | 'detachmentId'>): Prisma.PayrollLineWhereInput {
  return { detachmentId: f.detachmentId, ...(f.clientId ? { detachment: { clientId: f.clientId } } : {}) };
}

/** Employees limited by status and by their current client or detachment. */
export function employeeScope(f: Pick<ReportFilter, 'clientId' | 'detachmentId' | 'status'>): Prisma.EmployeeWhereInput {
  const assignment: Prisma.EmployeeAssignmentWhereInput = { endDate: null };
  if (f.detachmentId) assignment.detachmentId = f.detachmentId;
  if (f.clientId) assignment.detachment = { clientId: f.clientId };
  return { status: f.status, ...(f.clientId || f.detachmentId ? { assignments: { some: assignment } } : {}) };
}

/** The client and detachment names of a filter, for report titles: "All clients · All detachments". */
export async function scopeLabel(db: Db, f: Pick<ReportFilter, 'clientId' | 'detachmentId'>): Promise<string> {
  const [client, detachment] = await Promise.all([
    f.clientId ? db.client.findUnique({ where: { id: f.clientId }, select: { code: true, name: true } }) : null,
    f.detachmentId ? db.detachment.findUnique({ where: { id: f.detachmentId }, select: { name: true } }) : null,
  ]);
  return [client ? `${client.code} — ${client.name}` : 'All clients', detachment?.name ?? 'All detachments'].join(' · ');
}
