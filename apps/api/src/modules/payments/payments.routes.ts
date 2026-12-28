import { PaymentInput, PaymentUpdateInput } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf, requireAnyPermission, requirePermission } from '../../core/auth/index.js';
import { badRequest, idParam } from '../../core/http/index.js';
import { container } from '../../container.js';
import { todayManila } from '../../shared/format.js';

const Id = z.coerce.number().int().positive();
const AsOfQuery = z.object({ asOf: z.iso.date().optional(), clientId: Id.optional(), detachmentId: Id.optional(), includePaid: z.enum(['true', 'false']).optional() });

export const paymentRoutes: FastifyPluginAsync = async (app) => {
  const payments = container.payments;
  const canView = requireAnyPermission('payments.manage', 'billing.manage', 'reports.read');
  const canManage = requirePermission('payments.manage');

  app.get('/collections/statements', { preHandler: canView }, async (req) => {
    const q = AsOfQuery.parse(req.query);
    return payments.receivables(q.asOf ?? todayManila(), q, q.includePaid === 'true');
  });

  app.get('/collections/aging', { preHandler: canView }, async (req) => {
    const q = AsOfQuery.parse(req.query);
    return payments.aging(q.asOf ?? todayManila(), q);
  });

  app.get('/payments', { preHandler: canView }, async (req) => payments.list(z.object({ clientId: Id.optional(), detachmentId: Id.optional() }).parse(req.query)));

  // ─── Images of the payment's proof ────────────────────────────────────────

  app.post('/payments/:id/attachments', { preHandler: canManage }, async (req, reply) => {
    const id = idParam(req.params);
    await payments.assertExists(id);
    const file = await req.file();
    if (!file) throw badRequest('Choose an image to upload');
    const created = await payments.addImage(req, id, { filename: file.filename, mimetype: file.mimetype, data: await file.toBuffer() });
    return reply.status(201).send(created);
  });

  app.get('/payments/:id/attachments/:attachmentId', { preHandler: canView }, async (req, reply) => {
    const att = await payments.image(idParam(req.params), idParam(req.params, 'attachmentId'));
    return reply
      .header('Content-Type', att.mimeType)
      .header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(att.fileName)}`)
      .header('X-Content-Type-Options', 'nosniff')
      .send(att.data);
  });

  app.delete('/payments/:id/attachments/:attachmentId', { preHandler: canManage }, async (req) =>
    payments.removeImage(req, idParam(req.params), idParam(req.params, 'attachmentId')),
  );

  app.post('/payments', { preHandler: canManage }, async (req, reply) => reply.status(201).send(await payments.create(actorOf(req), PaymentInput.parse(req.body))));

  app.put('/payments/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    return payments.update(req, id, PaymentUpdateInput.parse(req.body));
  });

  app.delete('/payments/:id', { preHandler: canManage }, async (req) => payments.remove(req, idParam(req.params)));

  app.get('/collections/report.xlsx', { preHandler: requireAnyPermission('reports.export', 'payments.manage') }, async (req, reply) => {
    const q = AsOfQuery.parse(req.query);
    const { filename, data } = await payments.collectionReport(q.asOf ?? todayManila(), q);
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .send(data);
  });
};
