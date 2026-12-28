import { AdjustmentInput } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf, requireAnyPermission, requirePermission } from '../../core/auth/index.js';
import { idParam } from '../../core/http/index.js';
import { container } from '../../container.js';

const Id = z.coerce.number().int().positive();
const PeriodQuery = z.object({ periodId: Id });

export const payrollRoutes: FastifyPluginAsync = async (app) => {
  const payroll = container.payroll;
  const canView = requireAnyPermission('payroll.compute', 'periods.lockFinalize', 'reports.read');
  const canCompute = requirePermission('payroll.compute');

  app.get('/payroll/runs', { preHandler: canView }, async (req) => payroll.currentRun(PeriodQuery.parse(req.query).periodId));

  app.post('/payroll/runs', { preHandler: canCompute }, async (req, reply) => {
    const { periodId } = z.object({ periodId: z.number().int().positive() }).parse(req.body);
    return reply.status(201).send(await payroll.compute(actorOf(req), periodId));
  });

  app.get('/payroll/lines/:id', { preHandler: canView }, async (req) => payroll.line(idParam(req.params)));

  // ─── Adjustments ──────────────────────────────────────────────────────────

  app.get('/payroll/adjustments', { preHandler: canView }, async (req) => payroll.adjustments(PeriodQuery.parse(req.query).periodId));

  app.post('/payroll/adjustments', { preHandler: canCompute }, async (req, reply) =>
    reply.status(201).send(await payroll.addAdjustment(actorOf(req), AdjustmentInput.parse(req.body))),
  );

  app.put('/payroll/adjustments/:id', { preHandler: canCompute }, async (req) => {
    const id = idParam(req.params);
    return payroll.updateAdjustment(req, id, AdjustmentInput.parse(req.body));
  });

  app.delete('/payroll/adjustments/:id', { preHandler: canCompute }, async (req) => payroll.removeAdjustment(req, idParam(req.params)));
};
