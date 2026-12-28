import { ApprovalStatus, DecisionInput, DtrEntryInput, TimesheetInput, type SessionUser } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf, requireAuth, requirePermission } from '../../core/auth/index.js';
import { HttpError, idParam } from '../../core/http/index.js';
import { container } from '../../container.js';
import { requireDtr, scopeOf } from './dtr.scope.js';

// Review and approval of committed DTR entries. Only approved entries go to payroll and billing.

const Id = z.coerce.number().int().positive();
/** detachmentIds: comma-separated; none for every detachment. */
const EntryQuery = z.object({
  periodId: Id,
  detachmentIds: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((x) => Id.parse(x)) : undefined)),
  employeeId: Id.optional(),
  status: ApprovalStatus.optional(),
});
const PeriodQuery = z.object({ periodId: Id });
const PeriodBody = z.object({ periodId: z.number().int().positive() });

/** The employee the signed-in account belongs to: DTR Entry only enters their own DTR. */
function ownEmployee(user: SessionUser): number {
  const id = user.employeeId;
  if (!id) throw new HttpError(403, 'Your account is not linked to an employee. Ask an admin to link it on the Users page.');
  return id;
}

export const dtrEntryRoutes: FastifyPluginAsync = async (app) => {
  const entries = container.dtrEntries;
  // DTR Review: Admin and Approver review every detachment (less any they upload DTR for); Time &
  // Expense and Billing users only those listing them as approver. Unassigned ones stay closed.
  const canView = requireDtr('review');
  const canUpload = requireDtr('upload');

  app.get('/dtr/entries', { preHandler: canView }, async (req) => entries.entries(actorOf(req), await scopeOf(req, 'review'), EntryQuery.parse(req.query)));

  app.get('/dtr/timesheet', { preHandler: requireAuth }, async (req) => {
    const { periodId } = PeriodQuery.parse(req.query);
    const actor = actorOf(req);
    return entries.timesheet(actor, ownEmployee(actor.user), periodId);
  });

  app.put('/dtr/timesheet', { preHandler: requireAuth }, async (req) => {
    const actor = actorOf(req);
    return entries.saveTimesheet(actor, { ...TimesheetInput.parse(req.body), employeeId: ownEmployee(actor.user) });
  });

  app.get('/dtr/summary', { preHandler: canView }, async (req) => entries.summary(actorOf(req), await scopeOf(req, 'review'), PeriodQuery.parse(req.query).periodId));

  app.post('/dtr/entries/decide', { preHandler: canView }, async (req) => {
    const input = DecisionInput.parse(req.body);
    return entries.decide(actorOf(req), await scopeOf(req, 'review'), input);
  });

  app.put('/dtr/entries/:id', { preHandler: canUpload }, async (req) => {
    const id = idParam(req.params);
    const input = DtrEntryInput.parse(req.body);
    return entries.update(actorOf(req), await scopeOf(req, 'upload'), id, input);
  });

  app.delete('/dtr/entries/:id', { preHandler: canUpload }, async (req) => entries.remove(actorOf(req), await scopeOf(req, 'upload'), idParam(req.params)));
  app.post('/dtr/entries/recalculate', { preHandler: requirePermission('dtr.upload') }, async (req) => entries.recalculate(actorOf(req), PeriodBody.parse(req.body).periodId));
};
