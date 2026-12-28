import { PeriodInput, PeriodUpdateInput } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { actorOf, requireAuth, requirePermission } from '../../core/auth/index.js';
import { idParam } from '../../core/http/index.js';
import { container } from '../../container.js';

// Payroll periods (cut-offs): Open → Locked → Finalized. Rules live in periods.service.ts.

export const periodRoutes: FastifyPluginAsync = async (app) => {
  const { periods } = container;
  const compute = { preHandler: requirePermission('payroll.compute') };
  const lockFinalize = { preHandler: requirePermission('periods.lockFinalize') };

  app.get('/periods', { preHandler: requireAuth }, async () => periods.list());

  app.get('/periods/:id/checklist', { preHandler: requireAuth }, async (req) => periods.checklist(idParam(req.params)));

  app.post('/periods', compute, async (req, reply) => {
    const created = await periods.create(actorOf(req), PeriodInput.parse(req.body));
    return reply.status(201).send(created);
  });

  app.put('/periods/:id', compute, async (req) => periods.updatePayDate(actorOf(req), idParam(req.params), PeriodUpdateInput.parse(req.body)));

  app.delete('/periods/:id', compute, async (req) => periods.remove(actorOf(req), idParam(req.params)));

  app.post('/periods/:id/lock', lockFinalize, async (req) => periods.lock(actorOf(req), idParam(req.params)));

  app.post('/periods/:id/reopen', { preHandler: requirePermission('periods.reopen') }, async (req) => periods.reopen(actorOf(req), idParam(req.params)));

  app.post('/periods/:id/finalize', lockFinalize, async (req) => periods.finalize(actorOf(req), idParam(req.params)));
};
