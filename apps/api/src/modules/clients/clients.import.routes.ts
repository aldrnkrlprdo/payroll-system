import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../core/auth/index.js';
import { container } from '../../container.js';
import { sendWorkbook, uploadedWorkbook } from '../../shared/bulk-import.js';

// Bulk upload of clients and their detachments: a workbook with a Clients and a Detachments sheet,
// each row adding a new record or updating one on file. Blank cells keep what is on file.

export const clientBulkRoutes: FastifyPluginAsync = async (app) => {
  const canWrite = requirePermission('clients.write');

  app.get('/clients/bulk/template.xlsx', { preHandler: canWrite }, async (req, reply) => {
    const q = z.object({ current: z.enum(['0', '1']).default('0') }).parse(req.query);
    const { wb, filename } = await container.clientImport.template(q.current === '1');
    return sendWorkbook(reply, wb, filename);
  });

  /** Checks an uploaded workbook (`commit=0`), or saves it (`commit=1`) when no row has an error. */
  app.post('/clients/bulk', { preHandler: canWrite }, async (req) => {
    const q = z.object({ commit: z.enum(['0', '1']).default('0') }).parse(req.query);
    return container.clientImport.upload(req, await uploadedWorkbook(req), q.commit === '1');
  });
};
