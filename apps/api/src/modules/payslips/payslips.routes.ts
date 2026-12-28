import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { requireAnyPermission, requirePermission } from '../../core/auth/index.js';
import { idParam } from '../../core/http/index.js';
import { container } from '../../container.js';
import type { PdfFile } from './payslips.service.js';

function sendPdf(reply: FastifyReply, { filename, data }: PdfFile) {
  return reply
    .header('Content-Type', 'application/pdf')
    .header('Content-Disposition', `inline; filename="${filename.replace(/[^\w .-]+/g, '_')}"`)
    .send(data);
}

export const payslipRoutes: FastifyPluginAsync = async (app) => {
  const payslips = container.payslips;
  const canView = requireAnyPermission('payroll.compute', 'reports.read');

  app.get('/payroll/lines/:id/payslip.pdf', { preHandler: canView }, async (req, reply) => sendPdf(reply, await payslips.linePdf(idParam(req.params))));
  app.get('/payroll/runs/:id/payslips.pdf', { preHandler: canView }, async (req, reply) => sendPdf(reply, await payslips.runPdf(idParam(req.params))));
  app.post('/payroll/runs/:id/payslips', { preHandler: requirePermission('payroll.compute') }, async (req) => payslips.queueRun(req, idParam(req.params)));
};
