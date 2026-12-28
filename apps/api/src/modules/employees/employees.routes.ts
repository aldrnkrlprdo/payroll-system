import {
  type AllowanceBasis,
  allowanceInForce,
  type AllowanceKind,
  EmployeeAllowanceInput,
  type EmployeeAllowanceMode,
  EmployeeInput,
  EmployeeListQuery,
  type EmployeeSort,
  GOV_AGENCY_LABELS,
  hasPermission,
  LoanDeactivateInput,
  LoanInput,
  loanName,
  normalizeEmployeeNo,
} from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from 'fastify';
import { ContractualDeduction, scopeEmpty, STATUTORY_DEDUCTION_NAMES, statutoryKeyOf } from '@payroll/shared';
import { scopeOf } from '../dtr/dtr.scope.js';
import { forbidden, unauthorized } from '../../core/http/index.js';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { requirePermission } from '../../core/auth/index.js';
import { isoDate, money, todayManila, toDate } from '../../shared/format.js';
import { assertUnused, badRequest, idParam, notFound } from '../../core/http/index.js';
import { getSettings } from '../../shared/settings.js';
import { auditSnapshot, createEmployee, employeeInclude, fullName, serializeEmployee, updateEmployee, validateRate } from './employees.service.js';

type LoanData = z.output<typeof LoanInput>;

function serializeLoan(l: Prisma.EmployeeLoanGetPayload<object>) {
  return {
    id: l.id,
    employeeId: l.employeeId,
    agency: l.agency,
    type: l.type,
    status: l.status,
    grantedDate: isoDate(l.grantedDate),
    amortization: money(l.amortization),
    deductOn: l.deductOn,
    principal: money(l.principal),
    startDate: isoDate(l.startDate),
    endDate: isoDate(l.endDate),
    notes: l.notes,
  };
}

function loanColumns(input: LoanData) {
  return {
    agency: input.agency,
    type: input.type,
    status: input.status,
    grantedDate: toDate(input.grantedDate),
    amortization: input.amortization,
    deductOn: input.deductOn,
    principal: input.principal ?? null,
    startDate: toDate(input.startDate)!,
    endDate: toDate(input.endDate ?? null),
    notes: input.notes ?? null,
  };
}

/**
 * The loan type must be one of the agency's types in Settings. A loan keeps a type that has since
 * been taken off the list, as long as it isn't changed.
 */
async function assertLoanType(tx: Prisma.TransactionClient, input: LoanData, before?: { agency: string; type: string }) {
  if (before && before.agency === input.agency && before.type === input.type) return;
  const { loanTypes } = await getSettings(tx);
  if (!loanTypes.some((t) => t.agency === input.agency && t.name === input.type)) {
    const message = `${input.type} is not a ${GOV_AGENCY_LABELS[input.agency]} loan type in Settings`;
    throw badRequest(message, [{ path: 'type', message }]);
  }
}

type AllowanceData = z.output<typeof EmployeeAllowanceInput>;

function serializeAllowance(a: Prisma.EmployeeAllowanceGetPayload<object>) {
  return {
    id: a.id,
    employeeId: a.employeeId,
    mode: a.mode as EmployeeAllowanceMode,
    name: a.name,
    kind: a.kind as AllowanceKind,
    amount: money(a.amount),
    basis: a.basis as AllowanceBasis | null,
    taxable: a.taxable,
    startDate: isoDate(a.startDate)!,
    endDate: isoDate(a.endDate),
    notes: a.notes,
  };
}

/**
 * An override or exclusion names an allowance in Settings (it keeps one since taken off Settings,
 * as long as the name isn't changed); an employee's own allowance doesn't, or it would be paid
 * twice. One name has one entry at a time.
 */
async function checkAllowance(tx: Prisma.TransactionClient, employeeId: number, input: AllowanceData, before?: { id: number; name: string }): Promise<AllowanceData> {
  const fail = (path: string, message: string) => badRequest(message, [{ path, message }]);
  const { allowances } = await getSettings(tx);
  const inSettings = allowances.find((a) => a.name.toLowerCase() === input.name.toLowerCase());
  let name = input.name;
  if (input.mode === 'ADD' && inSettings) {
    throw fail('name', `${inSettings.name} is an allowance in Settings: override it or leave it out instead`);
  }
  // SSS, PhilHealth and Pag-IBIG (the Deductions tab) are in Settings → Deductions, by their own names.
  const statutory = statutoryKeyOf(input.name);
  if (statutory) name = STATUTORY_DEDUCTION_NAMES[statutory];
  else if (input.mode !== 'ADD') {
    if (inSettings) name = inSettings.name;
    else if (before?.name !== input.name) throw fail('name', `${input.name} is not an allowance in Settings`);
  }
  const others = await tx.employeeAllowance.findMany({
    where: { employeeId, name: { equals: name, mode: 'insensitive' }, ...(before ? { id: { not: before.id } } : {}) },
  });
  const clash = others.find((o) => allowanceInForce({ startDate: isoDate(o.startDate)!, endDate: isoDate(o.endDate) }, input.startDate, input.endDate ?? '9999-12-31'));
  if (clash) {
    const until = clash.endDate ? ` to ${isoDate(clash.endDate)}` : ' (ongoing)';
    throw fail('startDate', `Overlaps the ${clash.name} entry from ${isoDate(clash.startDate)}${until}. Set an Until Date on it first.`);
  }
  return { ...input, name };
}

function allowanceColumns(input: AllowanceData) {
  return {
    mode: input.mode,
    name: input.name,
    kind: input.kind,
    amount: input.amount ?? null,
    basis: input.basis ?? null,
    taxable: input.taxable,
    startDate: toDate(input.startDate)!,
    endDate: toDate(input.endDate ?? null),
    notes: input.notes ?? null,
  };
}

export const employeeRoutes: FastifyPluginAsync = async (app) => {
  const canRead = requirePermission('employees.read');
  const canWrite = requirePermission('employees.write');

  // The list also serves DTR Upload's employee picker (matching a row to an employee), so users
  // who upload DTR for a detachment can search it too.
  const canList: preHandlerAsyncHookHandler = async (req) => {
    if (!req.user) throw unauthorized();
    if (!hasPermission(req.user.role, 'employees.read') && scopeEmpty(await scopeOf(req, 'upload'))) throw forbidden();
  };

  app.get('/employees', { preHandler: canList }, async (req) => {
    const q = EmployeeListQuery.parse(req.query);
    const terms = q.search?.split(/[\s,]+/).filter(Boolean) ?? [];
    const where: Prisma.EmployeeWhereInput = {
      id: q.ids ? { in: q.ids } : undefined,
      status: q.status,
      AND: terms.map((t) => ({
        OR: [
          { lastName: { contains: t, mode: 'insensitive' } },
          { firstName: { contains: t, mode: 'insensitive' } },
          { employeeNo: { contains: t, mode: 'insensitive' } },
        ],
      })),
      assignments: q.detachmentId ? { some: { detachmentId: q.detachmentId, endDate: null } } : undefined,
    };
    const skip = (q.page - 1) * q.pageSize;
    const byName: Prisma.EmployeeOrderByWithRelationInput[] = [{ lastName: q.sort === 'name' ? q.dir : 'asc' }, { firstName: q.sort === 'name' ? q.dir : 'asc' }];
    const sortBy: Record<Exclude<EmployeeSort, 'detachment' | 'employeeNo'>, Prisma.EmployeeOrderByWithRelationInput[]> = {
      name: byName,
      position: [{ position: { name: q.dir } }, ...byName],
      dateHired: [{ dateHired: { sort: q.dir, nulls: 'last' } }, ...byName],
      status: [{ status: q.dir }, ...byName],
    };
    // The detachment is the current assignment's, which can't be ordered by in the query: order the
    // matching IDs here, then load the page.
    // Employee numbers in order as numbers ("1", "00002", "00010"), which the query can't do: order
    // the matching IDs here, then load the page. Without a number last either way.
    const byNumber = (a: string | null, b: string | null) => {
      if (a === b) return 0;
      if (a === null) return 1;
      if (b === null) return -1;
      return normalizeEmployeeNo(a).localeCompare(normalizeEmployeeNo(b), undefined, { numeric: true }) * (q.dir === 'asc' ? 1 : -1);
    };
    const pageIds =
      q.sort === 'employeeNo'
        ? (await prisma.employee.findMany({ where, select: { id: true, employeeNo: true }, orderBy: byName }))
            .map((e, k) => ({ ...e, k }))
            .sort((a, b) => byNumber(a.employeeNo, b.employeeNo) || a.k - b.k)
            .slice(skip, skip + q.pageSize)
            .map((e) => e.id)
        : q.sort === 'detachment'
        ? (
            await prisma.employee.findMany({
              where,
              select: { id: true, assignments: { where: { endDate: null }, orderBy: { startDate: 'desc' }, take: 1, select: { detachment: { select: { name: true } } } } },
              orderBy: byName,
            })
          )
            .map((e, k) => ({ id: e.id, k, post: e.assignments[0]?.detachment.name ?? null }))
            // Without a detachment last either way; the name order breaks ties.
            .sort((a, b) => (a.post === b.post ? a.k - b.k : a.post === null ? 1 : b.post === null ? -1 : a.post.localeCompare(b.post) * (q.dir === 'asc' ? 1 : -1)))
            .slice(skip, skip + q.pageSize)
            .map((e) => e.id)
        : null;
    const [total, found] = await Promise.all([
      prisma.employee.count({ where }),
      pageIds
        ? prisma.employee.findMany({ where: { id: { in: pageIds } }, include: employeeInclude })
        : prisma.employee.findMany({ where, include: employeeInclude, orderBy: sortBy[q.sort as Exclude<EmployeeSort, 'detachment' | 'employeeNo'>], skip, take: q.pageSize }),
    ]);
    const rows = pageIds ? pageIds.map((id) => found.find((e) => e.id === id)!) : found;
    return {
      total,
      page: q.page,
      pageSize: q.pageSize,
      rows: rows.map((e) => {
        const s = serializeEmployee(e, false);
        return {
          id: s.id,
          employeeNo: s.employeeNo,
          fullName: s.fullName,
          position: s.position.name,
          status: s.status,
          detachment: s.detachment ? `${s.detachment.name}` : null,
          client: s.detachment?.client.code ?? null,
          dateHired: s.dateHired,
          licenseExpiry: s.licenseExpiry,
        };
      }),
    };
  });

  app.get('/employees/:id', { preHandler: canRead }, async (req) => {
    const id = idParam(req.params);
    const e = await prisma.employee.findUnique({ where: { id }, include: employeeInclude });
    if (!e) throw notFound('Employee');
    const showSensitive = hasPermission(req.user!.role, 'employees.readSensitive');
    // RA 10173: access to personal information is logged.
    if (showSensitive) await audit(prisma, req, { action: 'employee.view', entity: 'employee', entityId: id });
    return serializeEmployee(e, showSensitive);
  });

  app.post('/employees', { preHandler: canWrite }, async (req, reply) => {
    const input = EmployeeInput.parse(req.body);
    const rate = await validateRate(prisma, input);
    const created = await prisma.$transaction((tx) => createEmployee(tx, req, input, rate));
    return reply.status(201).send(serializeEmployee(created, true));
  });

  app.put('/employees/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    const input = EmployeeInput.parse(req.body);
    const rate = await validateRate(prisma, input);
    const updated = await prisma.$transaction(async (tx) => {
      const before = await tx.employee.findUnique({ where: { id }, include: employeeInclude });
      if (!before) throw notFound('Employee');
      return updateEmployee(tx, req, before, input, rate);
    });
    return serializeEmployee(updated, true);
  });

  /** A contractual employee's deductions taken, ticked on their Deductions tab. */
  app.put('/employees/:id/contractual-deductions', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    const { deductions } = z.object({ deductions: z.array(ContractualDeduction).max(10) }).parse(req.body);
    const updated = await prisma.$transaction(async (tx) => {
      const before = await tx.employee.findUnique({ where: { id }, include: employeeInclude });
      if (!before) throw notFound('Employee');
      const after = await tx.employee.update({ where: { id }, data: { contractualDeductions: [...new Set(deductions)] }, include: employeeInclude });
      await audit(tx, req, { action: 'employee.update', entity: 'employee', entityId: id, before: auditSnapshot(before), after: auditSnapshot(after) });
      return after;
    });
    return serializeEmployee(updated, true);
  });

  /**
   * Removes an employee added by mistake, with their rate, deployment and loan records. One with
   * DTR, pay or other records is given a final status (resigned, terminated) instead.
   */
  app.delete('/employees/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await tx.employee.findUnique({
        where: { id },
        include: {
          ...employeeInclude,
          _count: { select: { dtrEntries: true, leaveRecords: true, attendance: true, expenses: true, payrollLines: true, adjustments: true, billingLines: true } },
        },
      });
      if (!before) throw notFound('Employee');
      const c = before._count;
      assertUnused(
        fullName(before),
        {
          'DTR entries': c.dtrEntries,
          'leave or attendance records': c.leaveRecords + c.attendance,
          expenses: c.expenses,
          'payroll records': c.payrollLines + c.adjustments,
          'billing records': c.billingLines,
        },
        'Set their status to Resigned or Terminated instead.',
      );
      await tx.employee.delete({ where: { id } });
      await audit(tx, req, { action: 'employee.delete', entity: 'employee', entityId: id, before: auditSnapshot(before) });
      return { id };
    });
  });

  // ─── History and loans ────────────────────────────────────────────────────

  app.get('/employees/:id/history', { preHandler: canRead }, async (req) => {
    const id = idParam(req.params);
    const [rates, assignments] = await Promise.all([
      prisma.employeeRate.findMany({ where: { employeeId: id }, orderBy: { effectiveFrom: 'desc' } }),
      prisma.employeeAssignment.findMany({
        where: { employeeId: id },
        orderBy: { startDate: 'desc' },
        include: { detachment: { select: { name: true, client: { select: { code: true } } } } },
      }),
    ]);
    return {
      rates: rates.map((r) => ({
        rateType: r.rateType,
        dailyRate: money(r.dailyRate),
        monthlyRate: money(r.monthlyRate),
        effectiveFrom: isoDate(r.effectiveFrom),
        effectiveTo: isoDate(r.effectiveTo),
      })),
      assignments: assignments.map((a) => ({
        detachment: a.detachment.name,
        client: a.detachment.client.code,
        startDate: isoDate(a.startDate),
        endDate: isoDate(a.endDate),
      })),
    };
  });

  app.get('/employees/:id/loans', { preHandler: canRead }, async (req) => {
    const id = idParam(req.params);
    const loans = await prisma.employeeLoan.findMany({ where: { employeeId: id }, orderBy: [{ endDate: 'asc' }, { startDate: 'desc' }] });
    return loans.map(serializeLoan);
  });

  app.post('/employees/:id/loans', { preHandler: canWrite }, async (req, reply) => {
    const employeeId = idParam(req.params);
    const input = LoanInput.parse(req.body);
    const loan = await prisma.$transaction(async (tx) => {
      const e = await tx.employee.findUnique({ where: { id: employeeId } });
      if (!e) throw notFound('Employee');
      await assertLoanType(tx, input);
      const created = await tx.employeeLoan.create({ data: { employeeId, ...loanColumns(input) } });
      await audit(tx, req, { action: 'loan.create', entity: 'employee_loan', entityId: created.id, after: { employee: fullName(e), ...serializeLoan(created) } });
      return created;
    });
    return reply.status(201).send(serializeLoan(loan));
  });

  /** Deactivates a loan: it is no longer deducted, and the date is kept as its Until Date. */
  app.post('/loans/:id/deactivate', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    const { endDate } = LoanDeactivateInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await tx.employeeLoan.findUnique({ where: { id } });
      if (!before) throw notFound('Loan');
      if (endDate < isoDate(before.startDate)!) {
        const message = `Before the loan's From Date (${isoDate(before.startDate)})`;
        throw badRequest(message, [{ path: 'endDate', message }]);
      }
      const updated = await tx.employeeLoan.update({ where: { id }, data: { status: 'INACTIVE', endDate: toDate(endDate) } });
      await audit(tx, req, { action: 'loan.deactivate', entity: 'employee_loan', entityId: id, before: serializeLoan(before), after: serializeLoan(updated) });
      return serializeLoan(updated);
    });
  });

  /** Corrects a loan. Deductions already in payroll keep the amounts they were taken at. */
  app.put('/loans/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    const input = LoanInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await tx.employeeLoan.findUnique({ where: { id } });
      if (!before) throw notFound('Loan');
      await assertLoanType(tx, input, before);
      const updated = await tx.employeeLoan.update({ where: { id }, data: loanColumns(input) });
      await audit(tx, req, { action: 'loan.update', entity: 'employee_loan', entityId: id, before: serializeLoan(before), after: serializeLoan(updated) });
      return serializeLoan(updated);
    });
  });

  /** Removes a loan entered by mistake. One already deducted in payroll is deactivated instead. */
  app.delete('/loans/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await tx.employeeLoan.findUnique({ where: { id }, include: { _count: { select: { deductions: true } } } });
      if (!before) throw notFound('Loan');
      // A loan payroll still deducts must be deactivated first. Once inactive or paid it can go:
      // its payroll deductions keep their agency, type and amount, and only lose the link to it.
      if (before.status === 'ACTIVE' || before.status === 'ON_HOLD') {
        assertUnused(`This ${loanName(before.agency, before.type)}`, { 'payroll deductions': before._count.deductions }, 'Deactivate it first.');
      }
      await tx.employeeLoan.delete({ where: { id } });
      await audit(tx, req, { action: 'loan.delete', entity: 'employee_loan', entityId: id, before: serializeLoan(before) });
      return { id };
    });
  });

  app.get('/employees/:id/allowances', { preHandler: canRead }, async (req) => {
    const id = idParam(req.params);
    const rows = await prisma.employeeAllowance.findMany({ where: { employeeId: id }, orderBy: [{ name: 'asc' }, { startDate: 'desc' }] });
    return rows.map(serializeAllowance);
  });

  app.post('/employees/:id/allowances', { preHandler: canWrite }, async (req, reply) => {
    const employeeId = idParam(req.params);
    const parsed = EmployeeAllowanceInput.parse(req.body);
    const created = await prisma.$transaction(async (tx) => {
      const e = await tx.employee.findUnique({ where: { id: employeeId } });
      if (!e) throw notFound('Employee');
      const input = await checkAllowance(tx, employeeId, parsed);
      const row = await tx.employeeAllowance.create({ data: { employeeId, ...allowanceColumns(input) } });
      await audit(tx, req, { action: 'allowance.create', entity: 'employee_allowance', entityId: row.id, after: { employee: fullName(e), ...serializeAllowance(row) } });
      return row;
    });
    return reply.status(201).send(serializeAllowance(created));
  });

  /** Changes an employee's allowance. Payrolls already computed keep what they paid until recomputed. */
  app.put('/allowances/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    const parsed = EmployeeAllowanceInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await tx.employeeAllowance.findUnique({ where: { id } });
      if (!before) throw notFound('Allowance');
      const input = await checkAllowance(tx, before.employeeId, parsed, before);
      const updated = await tx.employeeAllowance.update({ where: { id }, data: allowanceColumns(input) });
      await audit(tx, req, { action: 'allowance.update', entity: 'employee_allowance', entityId: id, before: serializeAllowance(before), after: serializeAllowance(updated) });
      return serializeAllowance(updated);
    });
  });

  /** Removes an employee's allowance. Payrolls already computed keep what they paid. */
  app.delete('/allowances/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await tx.employeeAllowance.findUnique({ where: { id } });
      if (!before) throw notFound('Allowance');
      await tx.employeeAllowance.delete({ where: { id } });
      await audit(tx, req, { action: 'allowance.delete', entity: 'employee_allowance', entityId: id, before: serializeAllowance(before) });
      return { id };
    });
  });
};
