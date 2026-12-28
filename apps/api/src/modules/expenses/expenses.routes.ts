import { DecisionInput, ExpenseInput, ExpenseStatus } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf, requireAnyPermission, requirePermission } from '../../core/auth/index.js';
import { badRequest, idParam } from '../../core/http/index.js';
import { container } from '../../container.js';

const Query = z.object({ periodId: z.coerce.number().int().positive(), status: ExpenseStatus.optional() });

export const expenseRoutes: FastifyPluginAsync = async (app) => {
  const expenses = container.expenses;
  const canView = requireAnyPermission('expenses.file', 'expenses.approve');
  const canFile = requirePermission('expenses.file');

  app.get('/expenses', { preHandler: canView }, async (req) => {
    const q = Query.parse(req.query);
    return expenses.list(q.periodId, q.status);
  });

  app.post('/expenses', { preHandler: canFile }, async (req, reply) =>
    reply.status(201).send(await expenses.create(actorOf(req), ExpenseInput.parse(req.body))),
  );

  app.put('/expenses/:id', { preHandler: canFile }, async (req) => {
    const id = idParam(req.params);
    return expenses.update(actorOf(req), id, ExpenseInput.parse(req.body));
  });

  app.delete('/expenses/:id', { preHandler: canFile }, async (req) => expenses.remove(actorOf(req), idParam(req.params)));

  app.post('/expenses/decide', { preHandler: requirePermission('expenses.approve') }, async (req) =>
    expenses.decide(actorOf(req), DecisionInput.parse(req.body)),
  );

  // ─── Receipts ─────────────────────────────────────────────────────────────

  app.post('/expenses/:id/attachments', { preHandler: canFile }, async (req, reply) => {
    const id = idParam(req.params);
    await expenses.assertTakesReceipts(id);
    const file = await req.file();
    if (!file) throw badRequest('Choose a file to upload');
    const created = await expenses.addReceipt(actorOf(req), id, { filename: file.filename, mimetype: file.mimetype, data: await file.toBuffer() });
    return reply.status(201).send(created);
  });

  app.get('/expenses/:id/attachments/:attachmentId', { preHandler: canView }, async (req, reply) => {
    const att = await expenses.receipt(idParam(req.params), idParam(req.params, 'attachmentId'));
    return reply
      .header('Content-Type', att.mimeType)
      .header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(att.fileName)}`)
      .header('X-Content-Type-Options', 'nosniff')
      .send(att.data);
  });

  app.delete('/expenses/:id/attachments/:attachmentId', { preHandler: canFile }, async (req) =>
    expenses.removeReceipt(actorOf(req), idParam(req.params), idParam(req.params, 'attachmentId')),
  );
};
