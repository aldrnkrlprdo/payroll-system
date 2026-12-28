import { randomUUID } from 'node:crypto';
import { PAYMENT_IMAGE_TYPES, PaymentInput, PaymentUpdateInput } from '@payroll/shared';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { badRequest, notFound } from '../../core/http/index.js';
import type { Db, Transaction } from '../../infrastructure/database/prisma.js';
import { safeFileName, verifyUpload } from '../../infrastructure/security/file-signature.js';
import type { FileStorage } from '../../infrastructure/storage/storage.js';
import { isoDate, money, toDate } from '../../shared/format.js';
import type { getSettings } from '../../shared/settings.js';
import { agingByDetachment, receivable } from './payments.aging.js';
import type { PaymentsRepository } from './payments.repository.js';
import { buildCollectionReport } from './payments.report.js';

// Client payments against issued statements, collection status, and aging.

interface Deps {
  db: Db;
  repo: PaymentsRepository;
  transaction: Transaction;
  storage: FileStorage;
  getSettings: typeof getSettings;
}

type NewPayment = ReturnType<typeof PaymentInput.parse>;
type PaymentUpdate = ReturnType<typeof PaymentUpdateInput.parse>;
type Actor = AuditActor & { user: { id: number } };
export interface ReceivableFilter {
  clientId?: number;
  detachmentId?: number;
}

const cents = (v: { toString(): string }) => Math.round(Number(v.toString()) * 100);

export function createPaymentsService({ db, repo, transaction, storage, getSettings }: Deps) {
  /** Issued statements with their balance and aging as of a date; paid ones only when asked. */
  async function receivables(asOf: string, filter: ReceivableFilter = {}, includePaid = false) {
    return (await repo.issuedStatements(db, filter)).map((s) => receivable(s, asOf)).filter((s) => includePaid || s.collectionStatus !== 'PAID');
  }

  return {
    receivables,

    aging: async (asOf: string, filter: ReceivableFilter) => ({ asOf, rows: agingByDetachment(await receivables(asOf, filter)) }),

    async collectionReport(asOf: string, filter: ReceivableFilter) {
      const [rows, settings] = await Promise.all([receivables(asOf, filter), getSettings(db)]);
      return { filename: `Collection report ${asOf}.xlsx`, data: await buildCollectionReport(settings.company.name, asOf, rows) };
    },

    async list(filter: ReceivableFilter) {
      return (await repo.list(db, filter)).map((p) => ({
        id: p.id,
        client: p.client,
        clientId: p.clientId,
        detachment: p.detachment,
        receivedDate: isoDate(p.receivedDate),
        amount: money(p.amount),
        method: p.method,
        referenceNo: p.referenceNo,
        notes: p.notes,
        applied: (p.allocations.reduce((n, a) => n + cents(a.amount), 0) / 100).toFixed(2),
        allocations: p.allocations.map((a) => ({ statementId: a.statement.id, statementNo: a.statement.statementNo, amount: money(a.amount) })),
        attachments: p.attachments,
      }));
    },

    /** Records a detachment's payment and applies it to its issued statements, each up to its balance. */
    create: (actor: Actor, input: NewPayment) =>
      transaction(async (tx) => {
        const detachment = await repo.detachment(tx, input.detachmentId);
        if (!detachment) throw notFound('Detachment');
        const ids = input.allocations.map((a) => a.statementId);
        if (new Set(ids).size !== ids.length) throw badRequest('Each statement can appear only once');
        const statements = await repo.lockStatements(tx, ids);
        for (const a of input.allocations) {
          const st = statements.find((s) => s.id === a.statementId);
          if (!st) throw notFound(`Statement ${a.statementId}`);
          if (st.detachmentId !== input.detachmentId) throw badRequest(`Statement ${st.statementNo} belongs to another detachment than ${detachment.name}`);
          if (st.status !== 'ISSUED') throw badRequest(`Statement ${st.statementNo ?? st.id} is not issued`);
          const balance = cents(st.totalAmount) - st.allocations.reduce((n, x) => n + cents(x.amount), 0);
          if (cents(a.amount) > balance) throw badRequest(`${a.amount} is more than the ${(balance / 100).toFixed(2)} left on ${st.statementNo}`);
        }
        const payment = await repo.create(tx, {
          clientId: detachment.clientId,
          detachmentId: input.detachmentId,
          receivedDate: toDate(input.receivedDate)!,
          amount: input.amount,
          method: input.method,
          referenceNo: input.referenceNo || null,
          notes: input.notes || null,
          recordedBy: actor.user.id,
          allocations: { create: input.allocations },
        });
        await audit(tx, actor, { action: 'payment.create', entity: 'payment', entityId: payment.id, after: input });
        return { id: payment.id };
      }),

    /** Corrects a payment's details. The amount can't drop below what is already applied to statements. */
    update: (actor: AuditActor, id: number, input: PaymentUpdate) =>
      transaction(async (tx) => {
        const before = await repo.withAllocations(tx, id);
        if (!before) throw notFound('Payment');
        const applied = before.allocations.reduce((n, a) => n + cents(a.amount), 0);
        if (cents(input.amount) < applied) {
          const message = `${(applied / 100).toFixed(2)} of this payment is applied to statements, so the amount can't be lower`;
          throw badRequest(message, [{ path: 'amount', message }]);
        }
        const row = await repo.update(tx, id, {
          receivedDate: toDate(input.receivedDate)!,
          amount: input.amount,
          method: input.method,
          referenceNo: input.referenceNo || null,
          notes: input.notes || null,
        });
        await audit(tx, actor, { action: 'payment.update', entity: 'payment', entityId: id, before, after: row });
        return { id };
      }),

    remove: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const before = await repo.withAllocations(tx, id);
        if (!before) throw notFound('Payment');
        await repo.delete(tx, id);
        await audit(tx, actor, { action: 'payment.delete', entity: 'payment', entityId: id, before });
        return { id };
      }),

    // ─── Images of the payment's proof ──────────────────────────────────────

    async assertExists(id: number) {
      if (!(await repo.exists(db, id))) throw notFound('Payment');
    },

    /** Stores a verified photo (JPG, PNG or WEBP by its bytes) of the deposit slip, check or receipt. */
    async addImage(actor: AuditActor, id: number, file: { filename: string; mimetype: string; data: Buffer }) {
      const verified = verifyUpload(file.data, file.mimetype, PAYMENT_IMAGE_TYPES);
      if (!verified) throw badRequest('Upload a photo (JPG, PNG or WEBP) of the deposit slip, check or receipt');
      const fileKey = `payments/${id}/${randomUUID()}${verified.ext}`;
      await storage.put(fileKey, file.data);
      return transaction(async (tx) => {
        const row = await repo.addAttachment(tx, { paymentId: id, fileKey, fileName: safeFileName(file.filename), mimeType: verified.mimeType, size: file.data.length });
        await audit(tx, actor, { action: 'paymentAttachment.create', entity: 'payment', entityId: id, after: { fileName: row.fileName } });
        return { id: row.id };
      });
    },

    async image(id: number, attachmentId: number) {
      const att = await repo.attachment(db, id, attachmentId);
      if (!att) throw notFound('Image');
      return { fileName: att.fileName, mimeType: att.mimeType, data: await storage.get(att.fileKey) };
    },

    removeImage: (actor: AuditActor, id: number, attachmentId: number) =>
      transaction(async (tx) => {
        const att = await repo.attachment(tx, id, attachmentId);
        if (!att) throw notFound('Image');
        await repo.deleteAttachment(tx, attachmentId);
        await audit(tx, actor, { action: 'paymentAttachment.delete', entity: 'payment', entityId: id, before: { fileName: att.fileName } });
        return { id: attachmentId };
      }),
  };
}

export type PaymentsService = ReturnType<typeof createPaymentsService>;
