import { ContractualDeduction, EmployeeAllowanceInput, EmployeeInput, EmployeeListQuery, hasPermission, LoanDeactivateInput, LoanInput, scopeEmpty } from '@payroll/shared';
import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { actorOf, requirePermission } from '../../core/auth/index.js';
import { forbidden, idParam, unauthorized } from '../../core/http/index.js';
import { container } from '../../container.js';
import { scopeOf } from '../dtr/dtr.scope.js';

export const employeeRoutes: FastifyPluginAsync = async (app) => {
  const employees = container.employees;
  const canRead = requirePermission('employees.read');
  const canWrite = requirePermission('employees.write');

  // The list also serves DTR Upload's employee picker (matching a row to an employee), so users
  // who upload DTR for a detachment can search it too.
  const canList: preHandlerAsyncHookHandler = async (req) => {
    if (!req.user) throw unauthorized();
    if (!hasPermission(req.user.role, 'employees.read') && scopeEmpty(await scopeOf(req, 'upload'))) throw forbidden();
  };

  app.get('/employees', { preHandler: canList }, async (req) => employees.list(EmployeeListQuery.parse(req.query)));

  app.get('/employees/:id', { preHandler: canRead }, async (req) => {
    const id = idParam(req.params);
    return employees.get(req, id, hasPermission(actorOf(req).user.role, 'employees.readSensitive'));
  });

  app.post('/employees', { preHandler: canWrite }, async (req, reply) => reply.status(201).send(await employees.create(req, EmployeeInput.parse(req.body))));

  app.put('/employees/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return employees.update(req, id, EmployeeInput.parse(req.body));
  });

  app.put('/employees/:id/contractual-deductions', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    const { deductions } = z.object({ deductions: z.array(ContractualDeduction).max(10) }).parse(req.body);
    return employees.setContractualDeductions(req, id, deductions);
  });

  app.delete('/employees/:id', { preHandler: canWrite }, async (req) => employees.remove(req, idParam(req.params)));

  // ─── History and loans ────────────────────────────────────────────────────

  app.get('/employees/:id/history', { preHandler: canRead }, async (req) => employees.history(idParam(req.params)));
  app.get('/employees/:id/loans', { preHandler: canRead }, async (req) => employees.loans(idParam(req.params)));

  app.post('/employees/:id/loans', { preHandler: canWrite }, async (req, reply) => {
    const employeeId = idParam(req.params);
    return reply.status(201).send(await employees.addLoan(req, employeeId, LoanInput.parse(req.body)));
  });

  app.post('/loans/:id/deactivate', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return employees.deactivateLoan(req, id, LoanDeactivateInput.parse(req.body).endDate);
  });

  app.put('/loans/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return employees.updateLoan(req, id, LoanInput.parse(req.body));
  });

  app.delete('/loans/:id', { preHandler: canWrite }, async (req) => employees.removeLoan(req, idParam(req.params)));

  // ─── Allowances ───────────────────────────────────────────────────────────

  app.get('/employees/:id/allowances', { preHandler: canRead }, async (req) => employees.allowances(idParam(req.params)));

  app.post('/employees/:id/allowances', { preHandler: canWrite }, async (req, reply) => {
    const employeeId = idParam(req.params);
    return reply.status(201).send(await employees.addAllowance(req, employeeId, EmployeeAllowanceInput.parse(req.body)));
  });

  app.put('/allowances/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return employees.updateAllowance(req, id, EmployeeAllowanceInput.parse(req.body));
  });

  app.delete('/allowances/:id', { preHandler: canWrite }, async (req) => employees.removeAllowance(req, idParam(req.params)));
};
