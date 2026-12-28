import { randomUUID } from 'node:crypto';
import { DecisionInput, ExpenseInput, ExpenseStatus, RECEIPT_TYPES } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { requireAnyPermission, requirePermission } from '../../core/auth/index.js';
import { isoDate, money, toDate } from '../../shared/format.js';
import { badRequest, conflict, idParam, notFound } from '../../core/http/index.js';
import { assertPeriodOpen } from '../../shared/period-status.js';
import { safeFileName, verifyUpload } from '../../infrastructure/security/file-signature.js';
import { fileStorage } from '../../infrastructure/storage/storage.js';
import { fullName } from '../employees/employees.service.js';

// Expense reimbursements: filed with receipts, approved or rejected, then paid through the
// payroll of their cut-off (outside gross pay, not taxed).

const Query = z.object({ periodId: z.coerce.number().int().positive(), status: ExpenseStatus.optional() });

const expenseInclude = {
  employee: { select: { employeeNo: true, lastName: true, firstName: true, middleName: true, suffix: true } },
  attachments: { select: { id: true, fileName: true, mimeType: true, size: true } },
} satisfies Prisma.ExpenseInclude;

async function editableExpense(tx: Prisma.TransactionClient, id: number) {
  const expense = await tx.expense.findUnique({ where: { id } });
  if (!expense) throw notFound('Expense');
  if (expense.status !== 'FILED') throw conflict(`This expense is already ${expense.status.toLowerCase()}`);
  await assertPeriodOpen(tx, expense.periodId);
  return expense;
}

export const expenseRoutes: FastifyPluginAsync = async (app) => {
  const canView = requireAnyPermission('expenses.file', 'expenses.approve');
  const canFile = requirePermission('expenses.file');

  app.get('/expenses', { preHandler: canView }, async (req) => {
    const q = Query.parse(req.query);
    const expenses = await prisma.expense.findMany({
      where: { periodId: q.periodId, status: q.status },
      include: expenseInclude,
      orderBy: [{ employee: { lastName: 'asc' } }, { expenseDate: 'asc' }],
    });
    const users = await prisma.user.findMany({
      where: { id: { in: [...new Set(expenses.flatMap((e) => [e.filedBy, e.approvedBy]).filter((v): v is number => v !== null))] } },
      select: { id: true, fullName: true },
    });
    const name = new Map(users.map((u) => [u.id, u.fullName]));
    return expenses.map((e) => ({
      id: e.id,
      employeeId: e.employeeId,
      employeeNo: e.employee.employeeNo,
      employeeName: fullName(e.employee),
      periodId: e.periodId,
      category: e.category,
      description: e.description,
      amount: money(e.amount),
      expenseDate: isoDate(e.expenseDate),
      status: e.status,
      filedBy: name.get(e.filedBy) ?? null,
      decidedBy: e.approvedBy ? (name.get(e.approvedBy) ?? null) : null,
      decidedAt: e.approvedAt,
      attachments: e.attachments,
    }));
  });

  app.post('/expenses', { preHandler: canFile }, async (req, reply) => {
    const input = ExpenseInput.parse(req.body);
    const created = await prisma.$transaction(async (tx) => {
      await assertPeriodOpen(tx, input.periodId);
      if (!(await tx.employee.findUnique({ where: { id: input.employeeId } }))) throw notFound('Employee');
      const row = await tx.expense.create({
        data: { ...input, expenseDate: toDate(input.expenseDate)!, filedBy: req.user!.id },
      });
      await audit(tx, req, { action: 'expense.create', entity: 'expense', entityId: row.id, after: row });
      return row;
    });
    return reply.status(201).send({ id: created.id });
  });

  app.put('/expenses/:id', { preHandler: canFile }, async (req) => {
    const id = idParam(req.params);
    const input = ExpenseInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await editableExpense(tx, id);
      if (input.periodId !== before.periodId) await assertPeriodOpen(tx, input.periodId);
      const row = await tx.expense.update({ where: { id }, data: { ...input, expenseDate: toDate(input.expenseDate)! } });
      await audit(tx, req, { action: 'expense.update', entity: 'expense', entityId: id, before, after: row });
      return { id };
    });
  });

  app.delete('/expenses/:id', { preHandler: canFile }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await tx.expense.findUnique({ where: { id } });
      if (!before) throw notFound('Expense');
      if (before.status === 'APPROVED' || before.status === 'PAID') throw conflict(`An ${before.status.toLowerCase()} expense can't be deleted`);
      await assertPeriodOpen(tx, before.periodId);
      await tx.expense.delete({ where: { id } });
      await audit(tx, req, { action: 'expense.delete', entity: 'expense', entityId: id, before });
      return { id };
    });
  });

  /** Approve or reject, or return to filed (PENDING). */
  app.post('/expenses/decide', { preHandler: requirePermission('expenses.approve') }, async (req) => {
    const input = DecisionInput.parse(req.body);
    if (input.decision === 'REJECTED' && !input.remarks) throw badRequest('Give a reason for rejecting');
    return prisma.$transaction(async (tx) => {
      const rows = await tx.expense.findMany({ where: { id: { in: input.ids } } });
      if (rows.some((r) => r.status === 'PAID')) throw conflict('Paid expenses can no longer change');
      for (const periodId of new Set(rows.map((r) => r.periodId))) await assertPeriodOpen(tx, periodId);
      const decided = input.decision !== 'PENDING';
      const result = await tx.expense.updateMany({
        where: { id: { in: input.ids } },
        data: {
          status: input.decision === 'PENDING' ? 'FILED' : input.decision,
          approvedBy: decided ? req.user!.id : null,
          approvedAt: decided ? new Date() : null,
        },
      });
      await audit(tx, req, { action: `expense.${input.decision.toLowerCase()}`, entity: 'expense', after: { ids: input.ids, remarks: input.remarks } });
      return { updated: result.count };
    });
  });

  // ─── Receipts ─────────────────────────────────────────────────────────────

  app.post('/expenses/:id/attachments', { preHandler: canFile }, async (req, reply) => {
    const id = idParam(req.params);
    // Refuse before reading or storing anything when the expense can't take receipts.
    await prisma.$transaction((tx) => editableExpense(tx, id));
    const file = await req.file();
    if (!file) throw badRequest('Choose a file to upload');
    const data = await file.toBuffer();
    const verified = verifyUpload(data, file.mimetype, RECEIPT_TYPES);
    if (!verified) throw badRequest('Attach a photo (JPG, PNG, WEBP) or a PDF of the receipt');
    const fileKey = `receipts/${id}/${randomUUID()}${verified.ext}`;
    await fileStorage.put(fileKey, data);
    const created = await prisma.$transaction(async (tx) => {
      await editableExpense(tx, id);
      const row = await tx.expenseAttachment.create({
        data: { expenseId: id, fileKey, fileName: safeFileName(file.filename), mimeType: verified.mimeType, size: data.length },
      });
      await audit(tx, req, { action: 'expenseAttachment.create', entity: 'expense', entityId: id, after: { fileName: row.fileName } });
      return row;
    });
    return reply.status(201).send({ id: created.id });
  });

  app.get('/expenses/:id/attachments/:attachmentId', { preHandler: canView }, async (req, reply) => {
    const id = idParam(req.params);
    const attachmentId = idParam(req.params, 'attachmentId');
    const att = await prisma.expenseAttachment.findFirst({ where: { id: attachmentId, expenseId: id } });
    if (!att) throw notFound('Attachment');
    const data = await fileStorage.get(att.fileKey);
    return reply
      .header('Content-Type', att.mimeType)
      .header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(att.fileName)}`)
      .header('X-Content-Type-Options', 'nosniff')
      .send(data);
  });

  app.delete('/expenses/:id/attachments/:attachmentId', { preHandler: canFile }, async (req) => {
    const id = idParam(req.params);
    const attachmentId = idParam(req.params, 'attachmentId');
    return prisma.$transaction(async (tx) => {
      await editableExpense(tx, id);
      const att = await tx.expenseAttachment.findFirst({ where: { id: attachmentId, expenseId: id } });
      if (!att) throw notFound('Attachment');
      await tx.expenseAttachment.delete({ where: { id: attachmentId } });
      await audit(tx, req, { action: 'expenseAttachment.delete', entity: 'expense', entityId: id, before: { fileName: att.fileName } });
      return { id: attachmentId };
    });
  });
};
