import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../../core/auth/index.js';
import { badRequest, idParam } from '../../core/http/index.js';
import { container } from '../../container.js';
import { requireDtr, scopeOf } from './dtr.scope.js';

// DTR import: upload → stage and validate → commit to dtr_entries (or discard).

const Id = z.coerce.number().int().positive();
const TemplateQuery = z.object({ periodId: Id.optional(), detachmentId: Id.optional() });
const UploadQuery = z.object({ periodId: Id, detachmentId: Id });
const MatchBody = z.object({ employeeId: z.number().int().positive() });
const ListQuery = z.object({ periodId: Id });

function sendXlsx(reply: FastifyReply, { filename, data }: { filename: string; data: Buffer }) {
  const ascii = filename.replace(/[^\w .-]+/g, '_');
  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`)
    .send(data);
}

export const dtrRoutes: FastifyPluginAsync = async (app) => {
  const imports = container.dtrImports;
  // Time & Expense (and Admin) upload every detachment's DTR; Approver and Billing users only the
  // detachments listing them as DTR uploader. Unassigned detachments are closed in every way.
  const canUpload = requireDtr('upload');
  const upload = (req: Parameters<typeof scopeOf>[0]) => scopeOf(req, 'upload');

  app.get('/dtr/template', { preHandler: canUpload }, async (req, reply) => sendXlsx(reply, await imports.template(await upload(req), TemplateQuery.parse(req.query))));
  app.get('/dtr/imports', { preHandler: canUpload }, async (req) => imports.list(await upload(req), ListQuery.parse(req.query).periodId));

  app.post('/dtr/imports', { preHandler: canUpload }, async (req, reply) => {
    const q = UploadQuery.parse(req.query);
    const file = await req.file();
    if (!file) throw badRequest('Choose a file to upload');
    if (!/\.xlsx$/i.test(file.filename)) throw badRequest('Upload an Excel workbook (.xlsx). Save .xls or .csv files as .xlsx first.');
    const created = await imports.upload(actorOf(req), await upload(req), q, { filename: file.filename, data: await file.toBuffer() });
    return reply.status(201).send(created);
  });

  app.get('/dtr/imports/:id', { preHandler: canUpload }, async (req) => imports.get(await upload(req), idParam(req.params)));
  app.get('/dtr/imports/:id/report', { preHandler: canUpload }, async (req, reply) => sendXlsx(reply, await imports.report(await upload(req), idParam(req.params))));
  app.post('/dtr/imports/:id/revalidate', { preHandler: canUpload }, async (req) => imports.revalidate(await upload(req), idParam(req.params)));

  app.post('/dtr/imports/:id/rows/:rowId/match', { preHandler: canUpload }, async (req) => {
    const id = idParam(req.params);
    const rowId = idParam(req.params, 'rowId');
    const { employeeId } = MatchBody.parse(req.body);
    return imports.match(actorOf(req), await upload(req), id, rowId, employeeId);
  });

  app.post('/dtr/imports/:id/commit', { preHandler: canUpload }, async (req) => imports.commit(actorOf(req), await upload(req), idParam(req.params)));
  app.post('/dtr/imports/:id/discard', { preHandler: canUpload }, async (req) => imports.discard(actorOf(req), await upload(req), idParam(req.params)));
};
