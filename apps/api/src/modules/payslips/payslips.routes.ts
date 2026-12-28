import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { requireAnyPermission, requirePermission } from '../../core/auth/index.js';
import { conflict, idParam, notFound } from '../../core/http/index.js';
import { enqueue, QUEUES } from '../../infrastructure/queue/jobs.js';
import { fileStorage } from '../../infrastructure/storage/storage.js';
import { payslipDocument, renderPdf } from './payslips.pdf.js';
import { loadPayslips } from './payslips.service.js';

function sendPdf(reply: FastifyReply, filename: string, data: Buffer) {
  return reply
    .header('Content-Type', 'application/pdf')
    .header('Content-Disposition', `inline; filename="${filename.replace(/[^\w .-]+/g, '_')}"`)
    .send(data);
}

export const payslipRoutes: FastifyPluginAsync = async (app) => {
  const canView = requireAnyPermission('payroll.compute', 'reports.read');

  /** One payslip: the stored PDF of a final run, otherwise rendered now (marked draft). */
  app.get('/payroll/lines/:id/payslip.pdf', { preHandler: canView }, async (req, reply) => {
    const id = idParam(req.params);
    const stored = await prisma.payslip.findUnique({ where: { lineId: id } });
    if (stored) {
      const data = await fileStorage.get(stored.fileKey).catch(() => null);
      if (data) return sendPdf(reply, `payslip-${id}.pdf`, data);
    }
    const slips = await loadPayslips({ id });
    if (!slips.length) throw notFound('Payroll line');
    return sendPdf(reply, `Payslip ${slips[0]!.employee.name} ${slips[0]!.period.code}.pdf`, await renderPdf(payslipDocument(slips)));
  });

  /** All payslips of a run in one PDF, for printing. */
  app.get('/payroll/runs/:id/payslips.pdf', { preHandler: canView }, async (req, reply) => {
    const runId = idParam(req.params);
    const slips = await loadPayslips({ runId });
    if (!slips.length) throw notFound('Payroll run');
    return sendPdf(reply, `Payslips ${slips[0]!.period.code}.pdf`, await renderPdf(payslipDocument(slips)));
  });

  /** Queues storing every payslip PDF of a final run (also done when the period is finalized). */
  app.post('/payroll/runs/:id/payslips', { preHandler: requirePermission('payroll.compute') }, async (req) => {
    const runId = idParam(req.params);
    const run = await prisma.payrollRun.findUnique({ where: { id: runId } });
    if (!run) throw notFound('Payroll run');
    if (run.status !== 'FINAL') throw conflict('Payslips are stored once the period is finalized. Draft payslips can be printed any time.');
    const jobId = await enqueue(QUEUES.payslips, { runId });
    await audit(prisma, req, { action: 'payslips.queue', entity: 'payroll_run', entityId: runId, after: { jobId } });
    return { queued: true };
  });
};
