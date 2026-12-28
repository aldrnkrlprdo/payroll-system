import { IssueInput, StatementStatus, StatementUpdateInput } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireAnyPermission, requirePermission } from '../../core/auth/index.js';
import { idParam } from '../../core/http/index.js';
import { container } from '../../container.js';

const Id = z.coerce.number().int().positive();
const ListQuery = z.object({ periodId: Id.optional(), clientId: Id.optional(), status: StatementStatus.optional() });

export const billingRoutes: FastifyPluginAsync = async (app) => {
  const billing = container.billing;
  const canView = requireAnyPermission('billing.manage', 'reports.read');
  const canManage = requirePermission('billing.manage');

  app.get('/billing/statements', { preHandler: canView }, async (req) => billing.list(ListQuery.parse(req.query)));
  app.get('/billing/statements/:id', { preHandler: canView }, async (req) => billing.get(idParam(req.params)));

  app.post('/billing/statements/generate', { preHandler: canManage }, async (req, reply) => {
    const { periodId } = z.object({ periodId: z.number().int().positive() }).parse(req.body);
    return reply.status(201).send(await billing.generate(req, periodId));
  });

  app.put('/billing/statements/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    return billing.update(req, id, StatementUpdateInput.parse(req.body));
  });

  app.post('/billing/statements/:id/issue', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    return billing.issue(req, id, IssueInput.parse(req.body));
  });

  app.delete('/billing/statements/:id', { preHandler: canManage }, async (req) => billing.remove(req, idParam(req.params)));
  app.post('/billing/statements/:id/void', { preHandler: canManage }, async (req) => billing.void(req, idParam(req.params)));

  app.get('/billing/statements/:id/excel', { preHandler: canView }, async (req, reply) => {
    const { filename, data } = await billing.excel(idParam(req.params));
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="${filename.replace(/[^\w .-]+/g, '_')}"`)
      .send(data);
  });
};
