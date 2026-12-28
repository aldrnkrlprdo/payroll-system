import { DecisionInput, type DtrScope } from '@payroll/shared';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { HttpError } from '../../core/http/index.js';
import type { Db, Transaction } from '../../infrastructure/database/prisma.js';
import { isoDate } from '../../shared/format.js';
import { assertNotOwnEntries, isOwnEntry, type Decider } from '../../shared/own-entry.js';
import type { getSettings } from '../../shared/settings.js';
import type { AttendanceRepository, LeaveFilter, LeaveRow } from './attendance.repository.js';
import { assertLeaveEditable } from '././leave.rules.js';
import { leaveSummary } from './leave.summary.js';
import { fullName } from '../employees/employees.service.js';

// Leave filed on DTR Entry: the list DTR Review shows, its approval there, and the Leave Summary.
// Paid leave is added by the payroll run.

interface Deps {
  db: Db;
  repo: AttendanceRepository;
  transaction: Transaction;
  getSettings: typeof getSettings;
}

function serializeLeave(l: LeaveRow, user: Decider) {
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

export function createAttendanceService({ db, repo, transaction, getSettings }: Deps) {
  return {
    async list(viewer: Decider, filter: LeaveFilter) {
      return (await repo.list(db, filter)).map((l) => serializeLeave(l, viewer));
    },

    async summary(year: number) {
      const [{ payroll, leaveCodes }, leave] = await Promise.all([getSettings(db), repo.overlapping(db, `${year}-01-01`, `${year}-12-31`)]);
      const employees = await repo.summaryEmployees(db, [...new Set(leave.map((l) => l.employeeId))]);
      return leaveSummary(year, employees, leave, { leaveCodes, vlCreditsPerYear: payroll.vlCreditsPerYear, slCreditsPerYear: payroll.slCreditsPerYear });
    },

    /** Approves, rejects or reopens leave in open cut-offs, within the detachments the user reviews. */
    async decide(actor: { user: Decider } & AuditActor, scope: DtrScope, input: ReturnType<typeof DecisionInput.parse>) {
      return transaction(async (tx) => {
        const rows = await repo.submitted(tx, input.ids);
        if (scope !== 'ALL') {
          // Only the leave of an employee assigned during it to a detachment the user reviews.
          for (const r of rows) {
            if (!(await repo.assignedDuring(tx, r.employeeId, scope, r.startDate, r.endDate))) {
              throw new HttpError(403, "Some of this leave is of an employee outside the detachments you're assigned to approve.");
            }
          }
        }
        assertNotOwnEntries(rows, actor.user, 'leave');
        for (const r of rows) await assertLeaveEditable(tx, isoDate(r.startDate)!, isoDate(r.endDate)!);
        const decided = input.decision !== 'PENDING';
        const updated = await repo.decide(tx, input.ids, {
          status: input.decision,
          approvedBy: decided ? actor.user.id : null,
          ...(input.remarks !== undefined ? { remarks: input.remarks || null } : {}),
        });
        await audit(tx, actor, { action: `leave.${input.decision.toLowerCase()}`, entity: 'leave_record', after: { ids: input.ids, remarks: input.remarks } });
        return { updated };
      });
    },
  };
}

export type AttendanceService = ReturnType<typeof createAttendanceService>;
