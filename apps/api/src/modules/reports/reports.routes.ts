import { EmploymentStatus, hasPermission } from '@payroll/shared';
import type ExcelJS from 'exceljs';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { actorOf, requirePermission } from '../../core/auth/index.js';
import { container } from '../../container.js';
import { ReportFilterQuery } from './reports.filters.js';

// Excel reports and the Bank of Commerce payroll file; the service builds them, these routes send them.

const Id = z.coerce.number().int().positive();
const RemittanceType = z.enum(['SSS', 'PHILHEALTH', 'PAGIBIG', 'TAX']);
const BocQuery = z.object({
  runId: Id,
  batch: z.coerce.number().int().min(1).max(999).default(1),
  uploadDate: z.iso.date().optional(),
});
const RegisterQuery = ReportFilterQuery.partial().extend({ runId: Id.optional(), periodId: Id.optional() });
const RemittanceQuery = ReportFilterQuery.partial().extend({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  type: RemittanceType,
});
const EmployeeListQuery = z.object({
  status: EmploymentStatus.optional(),
  clientId: Id.optional(),
  detachmentId: Id.optional(),
});
const BillingQuery = ReportFilterQuery.extend({ periodId: Id.optional() });

async function send(reply: FastifyReply, { filename, wb }: { filename: string; wb: ExcelJS.Workbook }) {
  const data = Buffer.from(await wb.xlsx.writeBuffer());
  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename="${filename.replace(/[^\w .-]+/g, '_')}"`)
    .send(data);
}

export const reportRoutes: FastifyPluginAsync = async (app) => {
  const reports = container.reports;
  const canExport = requirePermission('reports.export');
  // The bank file carries full account numbers.
  const canExportBank = [canExport, requirePermission('employees.readSensitive')];

  app.get('/reports/boc-payroll', { preHandler: canExportBank }, async (req) => reports.bocPreview(BocQuery.parse(req.query)));

  app.get('/reports/boc-payroll.txt', { preHandler: canExportBank }, async (req, reply) => {
    const q = BocQuery.parse(req.query);
    const { filename, text } = await reports.bocPayroll(actorOf(req), q);
    return reply.header('Content-Type', 'text/plain; charset=us-ascii').header('Content-Disposition', `attachment; filename="${filename}"`).send(text);
  });

  app.get('/reports/payroll-register.xlsx', { preHandler: canExport }, async (req, reply) => send(reply, await reports.payrollRegister(RegisterQuery.parse(req.query))));
  app.get('/reports/payroll-summary.xlsx', { preHandler: canExport }, async (req, reply) => send(reply, await reports.payrollSummary(ReportFilterQuery.parse(req.query))));

  app.get('/reports/remittance.xlsx', { preHandler: canExport }, async (req, reply) => {
    const q = RemittanceQuery.parse(req.query);
    // ID numbers show in full only to users allowed to see them.
    const showIds = hasPermission(actorOf(req).user.role, 'employees.readSensitive');
    return send(reply, await reports.remittance(q, showIds));
  });

  app.get('/reports/employees.xlsx', { preHandler: canExport }, async (req, reply) => send(reply, await reports.employees(EmployeeListQuery.parse(req.query))));
  app.get('/reports/billing-summary.xlsx', { preHandler: canExport }, async (req, reply) => send(reply, await reports.billingSummary(BillingQuery.parse(req.query))));
};
