import { hasPermission } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf, requirePermission } from '../../core/auth/index.js';
import { container } from '../../container.js';
import { sendWorkbook, uploadedWorkbook } from '../../shared/bulk-import.js';

// Bulk upload of the employee masterfile: a workbook of employees, each row adding a new employee
// or updating one already on file. Blank cells keep what is on file.

export const employeeBulkRoutes: FastifyPluginAsync = async (app) => {
  const canWrite = requirePermission('employees.write');
  const canSeeIds = (role: Parameters<typeof hasPermission>[0]) => hasPermission(role, 'employees.readSensitive');

  /** The upload template, with the employees on file when `current` is set (ID numbers only for roles that may see them). */
  app.get('/employees/bulk/template.xlsx', { preHandler: canWrite }, async (req, reply) => {
    const q = z.object({ current: z.enum(['0', '1']).default('0') }).parse(req.query);
    const { wb, filename } = await container.employeeImport.template(q.current === '1', canSeeIds(actorOf(req).user.role));
    return sendWorkbook(reply, wb, filename);
  });

  /** Checks an uploaded workbook (`commit=0`), or saves it (`commit=1`) when no row has an error. */
  app.post('/employees/bulk', { preHandler: canWrite }, async (req) => {
    const q = z.object({ commit: z.enum(['0', '1']).default('0') }).parse(req.query);
    return container.employeeImport.upload(req, await uploadedWorkbook(req), canSeeIds(actorOf(req).user.role), q.commit === '1');
  });
};
