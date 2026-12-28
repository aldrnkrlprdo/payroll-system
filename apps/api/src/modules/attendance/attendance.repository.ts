import type { Prisma } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';
import { toDate } from '../../shared/format.js';

export const leaveInclude = {
  employee: { select: { lastName: true, firstName: true, middleName: true, suffix: true, employeeNo: true, position: { select: { name: true } } } },
  import: { select: { uploadedBy: true } },
} satisfies Prisma.LeaveRecordInclude;

export type LeaveRow = Prisma.LeaveRecordGetPayload<{ include: typeof leaveInclude }>;

export interface LeaveFilter {
  employeeId?: number;
  status?: 'PENDING' | 'APPROVED' | 'REJECTED';
  from?: string;
  to?: string;
  /** Leave of employees assigned to these detachments during from–to. */
  detachmentIds?: number[];
}

const INACTIVE = ['RESIGNED', 'RETIRED', 'TERMINATED'] as const;

export const summaryEmployeeSelect = {
  id: true, employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true, group: true, status: true, vlCredits: true, slCredits: true,
} satisfies Prisma.EmployeeSelect;

export type SummaryEmployee = Prisma.EmployeeGetPayload<{ select: typeof summaryEmployeeSelect }>;

export const attendanceRepository = {
  /** Submitted leave (leave filed on DTR Entry shows once it is submitted), newest first. */
  list: (db: Db, q: LeaveFilter): Promise<LeaveRow[]> =>
    db.leaveRecord.findMany({
      where: {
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
    }),

  /** Approved and pending leave that overlaps start–end. */
  overlapping: (db: Db, start: string, end: string) =>
    db.leaveRecord.findMany({
      where: { draft: false, status: { in: ['APPROVED', 'PENDING'] }, startDate: { lte: toDate(end)! }, endDate: { gte: toDate(start)! } },
    }),

  /** Employees who aren't resigned, retired or terminated, and the given others. */
  summaryEmployees: (db: Db, alsoIds: number[]): Promise<SummaryEmployee[]> =>
    db.employee.findMany({ where: { OR: [{ status: { notIn: [...INACTIVE] } }, { id: { in: alsoIds } }] }, select: summaryEmployeeSelect }),

  submitted: (db: Db, ids: number[]) =>
    db.leaveRecord.findMany({ where: { id: { in: ids }, draft: false }, include: { import: { select: { uploadedBy: true } } } }),

  /** Whether the employee was assigned during start–end to one of the detachments. */
  assignedDuring: async (db: Db, employeeId: number, detachmentIds: number[], start: Date, end: Date) =>
    (await db.employeeAssignment.count({
      where: { employeeId, detachmentId: { in: detachmentIds }, startDate: { lte: end }, OR: [{ endDate: null }, { endDate: { gte: start } }] },
    })) > 0,

  decide: async (db: Db, ids: number[], data: Prisma.LeaveRecordUncheckedUpdateManyInput) =>
    (await db.leaveRecord.updateMany({ where: { id: { in: ids }, draft: false }, data })).count,
};

export type AttendanceRepository = typeof attendanceRepository;
