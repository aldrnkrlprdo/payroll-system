import { randomUUID } from 'node:crypto';
import { DecisionInput, ExpenseInput, RECEIPT_TYPES } from '@payroll/shared';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { badRequest, conflict, notFound } from '../../core/http/index.js';
import type { Db, Transaction } from '../../infrastructure/database/prisma.js';
import { safeFileName, verifyUpload } from '../../infrastructure/security/file-signature.js';
import type { FileStorage } from '../../infrastructure/storage/storage.js';
import { isoDate, money, toDate } from '../../shared/format.js';
import { assertPeriodOpen } from '../../shared/period-status.js';
import { fullName } from '../employees/employees.service.js';
import type { ExpensesRepository } from './expenses.repository.js';

// Expense reimbursements: filed with receipts, approved or rejected, then paid through the
// payroll of their cut-off (outside gross pay, not taxed).

interface Deps {
  db: Db;
  repo: ExpensesRepository;
  transaction: Transaction;
  storage: FileStorage;
}

type Input = ReturnType<typeof ExpenseInput.parse>;
type Decision = ReturnType<typeof DecisionInput.parse>;
type Actor = AuditActor & { user: { id: number } };
export type ExpenseStatusFilter = Parameters<ExpensesRepository['list']>[2];

export function createExpensesService({ db, repo, transaction, storage }: Deps) {
  /** An expense that can still change: filed, in an open cut-off. */
  async function editable(tx: Db, id: number) {
    const expense = await repo.find(tx, id);
    if (!expense) throw notFound('Expense');
    if (expense.status !== 'FILED') throw conflict(`This expense is already ${expense.status.toLowerCase()}`);
    await assertPeriodOpen(tx, expense.periodId);
    return expense;
  }

  return {
    async list(periodId: number, status?: ExpenseStatusFilter) {
      const expenses = await repo.list(db, periodId, status);
      const name = await repo.userNames(db, [...new Set(expenses.flatMap((e) => [e.filedBy, e.approvedBy]).filter((v): v is number => v !== null))]);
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
    },

    create: (actor: Actor, input: Input) =>
      transaction(async (tx) => {
        await assertPeriodOpen(tx, input.periodId);
        if (!(await repo.employeeExists(tx, input.employeeId))) throw notFound('Employee');
        const row = await repo.create(tx, { ...input, expenseDate: toDate(input.expenseDate)!, filedBy: actor.user.id });
        await audit(tx, actor, { action: 'expense.create', entity: 'expense', entityId: row.id, after: row });
        return { id: row.id };
      }),

    update: (actor: Actor, id: number, input: Input) =>
      transaction(async (tx) => {
        const before = await editable(tx, id);
        if (input.periodId !== before.periodId) await assertPeriodOpen(tx, input.periodId);
        const row = await repo.update(tx, id, { ...input, expenseDate: toDate(input.expenseDate)! });
        await audit(tx, actor, { action: 'expense.update', entity: 'expense', entityId: id, before, after: row });
        return { id };
      }),

    remove: (actor: Actor, id: number) =>
      transaction(async (tx) => {
        const before = await repo.find(tx, id);
        if (!before) throw notFound('Expense');
        if (before.status === 'APPROVED' || before.status === 'PAID') throw conflict(`An ${before.status.toLowerCase()} expense can't be deleted`);
        await assertPeriodOpen(tx, before.periodId);
        await repo.delete(tx, id);
        await audit(tx, actor, { action: 'expense.delete', entity: 'expense', entityId: id, before });
        return { id };
      }),

    /** Approve or reject, or return to filed (PENDING). */
    async decide(actor: Actor, input: Decision) {
      if (input.decision === 'REJECTED' && !input.remarks) throw badRequest('Give a reason for rejecting');
      return transaction(async (tx) => {
        const rows = await repo.findMany(tx, input.ids);
        if (rows.some((r) => r.status === 'PAID')) throw conflict('Paid expenses can no longer change');
        for (const periodId of new Set(rows.map((r) => r.periodId))) await assertPeriodOpen(tx, periodId);
        const decided = input.decision !== 'PENDING';
        const updated = await repo.decide(tx, input.ids, {
          status: input.decision === 'PENDING' ? 'FILED' : input.decision,
          approvedBy: decided ? actor.user.id : null,
          approvedAt: decided ? new Date() : null,
        });
        await audit(tx, actor, { action: `expense.${input.decision.toLowerCase()}`, entity: 'expense', after: { ids: input.ids, remarks: input.remarks } });
        return { updated };
      });
    },

    /** Refuses before anything is read or stored when the expense can't take receipts. */
    assertTakesReceipts: (id: number) => transaction((tx) => editable(tx, id)).then(() => undefined),

    /** Stores a verified receipt (JPG, PNG, WEBP or PDF by its bytes) and attaches it. */
    async addReceipt(actor: Actor, id: number, file: { filename: string; mimetype: string; data: Buffer }) {
      const verified = verifyUpload(file.data, file.mimetype, RECEIPT_TYPES);
      if (!verified) throw badRequest('Attach a photo (JPG, PNG, WEBP) or a PDF of the receipt');
      const fileKey = `receipts/${id}/${randomUUID()}${verified.ext}`;
      await storage.put(fileKey, file.data);
      return transaction(async (tx) => {
        await editable(tx, id);
        const row = await repo.addAttachment(tx, { expenseId: id, fileKey, fileName: safeFileName(file.filename), mimeType: verified.mimeType, size: file.data.length });
        await audit(tx, actor, { action: 'expenseAttachment.create', entity: 'expense', entityId: id, after: { fileName: row.fileName } });
        return { id: row.id };
      });
    },

    async receipt(id: number, attachmentId: number) {
      const att = await repo.attachment(db, id, attachmentId);
      if (!att) throw notFound('Attachment');
      return { fileName: att.fileName, mimeType: att.mimeType, data: await storage.get(att.fileKey) };
    },

    removeReceipt: (actor: Actor, id: number, attachmentId: number) =>
      transaction(async (tx) => {
        await editable(tx, id);
        const att = await repo.attachment(tx, id, attachmentId);
        if (!att) throw notFound('Attachment');
        await repo.deleteAttachment(tx, attachmentId);
        await audit(tx, actor, { action: 'expenseAttachment.delete', entity: 'expense', entityId: id, before: { fileName: att.fileName } });
        return { id: attachmentId };
      }),
  };
}

export type ExpensesService = ReturnType<typeof createExpensesService>;
