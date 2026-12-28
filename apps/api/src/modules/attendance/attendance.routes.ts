import { canOpen, DecisionInput, scopeEmpty } from '@payroll/shared';
import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../../core/auth/index.js';
import { forbidden, unauthorized } from '../../core/http/index.js';
import { container } from '../../container.js';
import { requireDtr, scopeOf, withinScope } from '../dtr/dtr.scope.js';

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
const SummaryQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) });

export const attendanceRoutes: FastifyPluginAsync = async (app) => {
  const leave = container.attendance;

  // The Leave Summary page's roles see everyone's leave; DTR Review (review=true) shows only the
  // leave of the employees of the detachments the user reviews.
  const canSummary: preHandlerAsyncHookHandler = async (req) => {
    if (!req.user) throw unauthorized();
    if (!canOpen(req.user.role, 'leaveSummary')) throw forbidden();
  };
  const canView: preHandlerAsyncHookHandler = async (req) => {
    if (!req.user) throw unauthorized();
    if (!canOpen(req.user.role, 'leaveSummary') && scopeEmpty(await scopeOf(req, 'review'))) throw forbidden();
  };

  app.get('/leave', { preHandler: canView }, async (req) => {
    const { review, ...q } = LeaveQuery.parse(req.query);
    const { user } = actorOf(req);
    const scoped = review || !canOpen(user.role, 'leaveSummary');
    return leave.list(user, scoped ? { ...q, detachmentIds: withinScope(await scopeOf(req, 'review'), q.detachmentIds) } : q);
  });

  // Lists the employees who aren't resigned, retired or terminated, and anyone with leave that year.
  app.get('/leave/summary', { preHandler: canSummary }, async (req) => leave.summary(SummaryQuery.parse(req.query).year));

  app.post('/leave/decide', { preHandler: requireDtr('review') }, async (req) => {
    const input = DecisionInput.parse(req.body);
    return leave.decide(actorOf(req), await scopeOf(req, 'review'), input);
  });
};
