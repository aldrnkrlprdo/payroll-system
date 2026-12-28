import { AGING_BUCKET_LABELS, agingBucket, AgingBucket, collectionStatus, COLLECTION_STATUS_LABELS, daysPastDue, PAYMENT_IMAGE_TYPES, PaymentInput, PaymentUpdateInput } from '@payroll/shared';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { requireAnyPermission, requirePermission } from '../../core/auth/index.js';
import { isoDate, money, todayManila, toDate } from '../../shared/format.js';
import { badRequest, idParam, notFound } from '../../core/http/index.js';
import { getSettings } from '../../shared/settings.js';
import { safeFileName, verifyUpload } from '../../infrastructure/security/file-signature.js';
import { fileStorage } from '../../infrastructure/storage/storage.js';
import { serializeStatement } from '../billing/billing.serialize.js';

// Client payments against issued statements, collection status, and aging.

const Id = z.coerce.number().int().positive();
const AsOfQuery = z.object({ asOf: z.iso.date().optional(), clientId: Id.optional(), detachmentId: Id.optional(), includePaid: z.enum(['true', 'false']).optional() });
const cents = (v: { toString(): string }) => Math.round(Number(v.toString()) * 100);

const statementInclude = {
  client: { select: { id: true, code: true, name: true, paymentTermsDays: true } },
  detachment: { select: { id: true, name: true, buCode: true } },
  period: { select: { id: true, code: true, startDate: true, endDate: true, status: true } },
  allocations: { select: { amount: true } },
} satisfies Prisma.BillingStatementInclude;

/** Issued statements with their balance, days past due, aging bucket and collection status as of a date. */
export async function receivables(asOf: string, filter: { clientId?: number; detachmentId?: number } = {}, includePaid = false) {
  const rows = await prisma.billingStatement.findMany({
    where: { status: 'ISSUED', clientId: filter.clientId, detachmentId: filter.detachmentId },
    include: statementInclude,
    orderBy: [{ client: { name: 'asc' } }, { dueDate: 'asc' }],
  });
  return rows
    .map((s) => {
      const base = serializeStatement(s);
      const days = daysPastDue(base.dueDate!, asOf);
      const status = collectionStatus(cents(s.totalAmount), cents(base.paid), days);
      return { ...base, daysPastDue: Math.max(0, days), bucket: status === 'PAID' ? null : agingBucket(days), collectionStatus: status };
    })
    .filter((s) => includePaid || s.collectionStatus !== 'PAID');
}

/**
 * Outstanding balances per detachment (store) and aging bucket, by client then detachment, with each
 * open statement (SOA) of the detachment, oldest due first. A statement without a detachment counts
 * under its client alone.
 */
function agingByDetachment(rows: Awaited<ReturnType<typeof receivables>>) {
  type Soa = { id: number; statementNo: string | null; period: string; dueDate: string | null; daysPastDue: number; bucket: AgingBucket; balance: string };
  type Row = { clientId: number; code: string; name: string; detachmentId: number | null; detachment: string | null; buckets: Record<AgingBucket, number>; total: number; statements: Soa[] };
  const groups = new Map<string, Row>();
  for (const r of rows) {
    if (!r.bucket) continue;
    const key = `${r.client.id}:${r.detachment?.id ?? ''}`;
    const g = groups.get(key) ?? {
      clientId: r.client.id,
      code: r.client.code,
      name: r.client.name,
      detachmentId: r.detachment?.id ?? null,
      detachment: r.detachment?.name ?? null,
      buckets: Object.fromEntries(AgingBucket.options.map((b) => [b, 0])) as Record<AgingBucket, number>,
      total: 0,
      statements: [],
    };
    const bal = cents(r.balance);
    g.buckets[r.bucket] += bal;
    g.total += bal;
    g.statements.push({ id: r.id, statementNo: r.statementNo, period: r.period.code, dueDate: r.dueDate, daysPastDue: r.daysPastDue, bucket: r.bucket, balance: r.balance });
    groups.set(key, g);
  }
  const fmt = (v: number) => (v / 100).toFixed(2);
  return [...groups.values()]
    .sort((x, y) => x.name.localeCompare(y.name) || (x.detachment ?? '').localeCompare(y.detachment ?? ''))
    .map((g) => ({
      ...g,
      buckets: Object.fromEntries(Object.entries(g.buckets).map(([k, v]) => [k, fmt(v)])) as Record<AgingBucket, string>,
      total: fmt(g.total),
    }));
}

export const paymentRoutes: FastifyPluginAsync = async (app) => {
  const canView = requireAnyPermission('payments.manage', 'billing.manage', 'reports.read');
  const canManage = requirePermission('payments.manage');

  app.get('/collections/statements', { preHandler: canView }, async (req) => {
    const q = AsOfQuery.parse(req.query);
    return receivables(q.asOf ?? todayManila(), q, q.includePaid === 'true');
  });

  app.get('/collections/aging', { preHandler: canView }, async (req) => {
    const q = AsOfQuery.parse(req.query);
    const asOf = q.asOf ?? todayManila();
    return { asOf, rows: agingByDetachment(await receivables(asOf, q)) };
  });

  app.get('/payments', { preHandler: canView }, async (req) => {
    const q = z.object({ clientId: Id.optional(), detachmentId: Id.optional() }).parse(req.query);
    const payments = await prisma.payment.findMany({
      where: { clientId: q.clientId, detachmentId: q.detachmentId },
      include: {
        client: { select: { code: true, name: true } },
        detachment: { select: { id: true, name: true } },
        allocations: { include: { statement: { select: { id: true, statementNo: true } } } },
        attachments: { select: { id: true, fileName: true, mimeType: true, size: true }, orderBy: { id: 'asc' } },
      },
      orderBy: [{ receivedDate: 'desc' }, { id: 'desc' }],
      take: 500,
    });
    return payments.map((p) => ({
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
  });

  // ─── Images of the payment's proof ────────────────────────────────────────

  app.post('/payments/:id/attachments', { preHandler: canManage }, async (req, reply) => {
    const id = idParam(req.params);
    if (!(await prisma.payment.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Payment');
    const file = await req.file();
    if (!file) throw badRequest('Choose an image to upload');
    const data = await file.toBuffer();
    const verified = verifyUpload(data, file.mimetype, PAYMENT_IMAGE_TYPES);
    if (!verified) throw badRequest('Upload a photo (JPG, PNG or WEBP) of the deposit slip, check or receipt');
    const fileKey = `payments/${id}/${randomUUID()}${verified.ext}`;
    await fileStorage.put(fileKey, data);
    const created = await prisma.$transaction(async (tx) => {
      const row = await tx.paymentAttachment.create({
        data: { paymentId: id, fileKey, fileName: safeFileName(file.filename), mimeType: verified.mimeType, size: data.length },
      });
      await audit(tx, req, { action: 'paymentAttachment.create', entity: 'payment', entityId: id, after: { fileName: row.fileName } });
      return row;
    });
    return reply.status(201).send({ id: created.id });
  });

  app.get('/payments/:id/attachments/:attachmentId', { preHandler: canView }, async (req, reply) => {
    const id = idParam(req.params);
    const attachmentId = idParam(req.params, 'attachmentId');
    const att = await prisma.paymentAttachment.findFirst({ where: { id: attachmentId, paymentId: id } });
    if (!att) throw notFound('Image');
    const data = await fileStorage.get(att.fileKey);
    return reply
      .header('Content-Type', att.mimeType)
      .header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(att.fileName)}`)
      .header('X-Content-Type-Options', 'nosniff')
      .send(data);
  });

  app.delete('/payments/:id/attachments/:attachmentId', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    const attachmentId = idParam(req.params, 'attachmentId');
    return prisma.$transaction(async (tx) => {
      const att = await tx.paymentAttachment.findFirst({ where: { id: attachmentId, paymentId: id } });
      if (!att) throw notFound('Image');
      await tx.paymentAttachment.delete({ where: { id: attachmentId } });
      await audit(tx, req, { action: 'paymentAttachment.delete', entity: 'payment', entityId: id, before: { fileName: att.fileName } });
      return { id: attachmentId };
    });
  });

  /** Records a detachment's payment and applies it to its issued statements, each up to its balance. */
  app.post('/payments', { preHandler: canManage }, async (req, reply) => {
    const input = PaymentInput.parse(req.body);
    const created = await prisma.$transaction(async (tx) => {
      const detachment = await tx.detachment.findUnique({ where: { id: input.detachmentId }, select: { clientId: true, name: true } });
      if (!detachment) throw notFound('Detachment');
      const ids = input.allocations.map((a) => a.statementId);
      if (new Set(ids).size !== ids.length) throw badRequest('Each statement can appear only once');
      // Lock the statements so two payments can't both use the same balance.
      await tx.$queryRaw`SELECT id FROM billing_statements WHERE id IN (${Prisma.join(ids)}) FOR UPDATE`;
      const statements = await tx.billingStatement.findMany({ where: { id: { in: ids } }, include: { allocations: true } });
      for (const a of input.allocations) {
        const st = statements.find((s) => s.id === a.statementId);
        if (!st) throw notFound(`Statement ${a.statementId}`);
        if (st.detachmentId !== input.detachmentId) throw badRequest(`Statement ${st.statementNo} belongs to another detachment than ${detachment.name}`);
        if (st.status !== 'ISSUED') throw badRequest(`Statement ${st.statementNo ?? st.id} is not issued`);
        const balance = cents(st.totalAmount) - st.allocations.reduce((n, x) => n + cents(x.amount), 0);
        if (cents(a.amount) > balance) throw badRequest(`${a.amount} is more than the ${(balance / 100).toFixed(2)} left on ${st.statementNo}`);
      }
      const payment = await tx.payment.create({
        data: {
          clientId: detachment.clientId,
          detachmentId: input.detachmentId,
          receivedDate: toDate(input.receivedDate)!,
          amount: input.amount,
          method: input.method,
          referenceNo: input.referenceNo || null,
          notes: input.notes || null,
          recordedBy: req.user!.id,
          allocations: { create: input.allocations },
        },
      });
      await audit(tx, req, { action: 'payment.create', entity: 'payment', entityId: payment.id, after: input });
      return payment;
    });
    return reply.status(201).send({ id: created.id });
  });

  /** Corrects a payment's details. The amount can't drop below what is already applied to statements. */
  app.put('/payments/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    const input = PaymentUpdateInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await tx.payment.findUnique({ where: { id }, include: { allocations: true } });
      if (!before) throw notFound('Payment');
      const applied = before.allocations.reduce((n, a) => n + cents(a.amount), 0);
      if (cents(input.amount) < applied) {
        const message = `${(applied / 100).toFixed(2)} of this payment is applied to statements, so the amount can't be lower`;
        throw badRequest(message, [{ path: 'amount', message }]);
      }
      const row = await tx.payment.update({
        where: { id },
        data: { receivedDate: toDate(input.receivedDate)!, amount: input.amount, method: input.method, referenceNo: input.referenceNo || null, notes: input.notes || null },
      });
      await audit(tx, req, { action: 'payment.update', entity: 'payment', entityId: id, before, after: row });
      return { id };
    });
  });

  app.delete('/payments/:id', { preHandler: canManage }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const before = await tx.payment.findUnique({ where: { id }, include: { allocations: true } });
      if (!before) throw notFound('Payment');
      await tx.payment.delete({ where: { id } });
      await audit(tx, req, { action: 'payment.delete', entity: 'payment', entityId: id, before });
      return { id };
    });
  });

  /** Collection report: every open statement with its aging, plus a summary per detachment and bucket. */
  app.get('/collections/report.xlsx', { preHandler: requireAnyPermission('reports.export', 'payments.manage') }, async (req, reply) => {
    const q = AsOfQuery.parse(req.query);
    const asOf = q.asOf ?? todayManila();
    const rows = await receivables(asOf, q);
    const settings = await getSettings(prisma);
    const wb = new ExcelJS.Workbook();
    wb.creator = settings.company.name;
    const MONEY = '#,##0.00';

    const summary = wb.addWorksheet('Aging summary');
    summary.addRow([settings.company.name]).font = { bold: true, size: 12 };
    summary.addRow([`Collection report as of ${asOf}`]);
    summary.addRow([]);
    const head = summary.addRow(['Client', 'Detachment / store', 'SOA', ...AgingBucket.options.map((b) => AGING_BUCKET_LABELS[b]), 'Total outstanding']);
    head.font = { bold: true };
    const aging = agingByDetachment(rows);
    for (const c of aging) {
      const r = summary.addRow([`${c.code} — ${c.name}`, c.detachment ?? '', '', ...AgingBucket.options.map((b) => Number(c.buckets[b])), Number(c.total)]);
      r.font = { bold: true };
      for (let k = 4; k <= AgingBucket.options.length + 4; k++) r.getCell(k).numFmt = MONEY;
      // Each SOA under its detachment, its balance in its bucket.
      for (const s of c.statements) {
        const sr = summary.addRow(['', '', `${s.statementNo ?? ''} (${s.period})`, ...AgingBucket.options.map((b) => (b === s.bucket ? Number(s.balance) : null)), Number(s.balance)]);
        for (let k = 4; k <= AgingBucket.options.length + 4; k++) sr.getCell(k).numFmt = MONEY;
      }
    }
    const totalRow = summary.addRow([
      'TOTAL',
      '',
      '',
      ...AgingBucket.options.map((b) => aging.reduce((n, c) => n + Number(c.buckets[b]), 0)),
      aging.reduce((n, c) => n + Number(c.total), 0),
    ]);
    totalRow.font = { bold: true };
    for (let k = 4; k <= AgingBucket.options.length + 4; k++) totalRow.getCell(k).numFmt = MONEY;
    summary.getColumn(1).width = 36;
    summary.getColumn(2).width = 28;
    summary.getColumn(3).width = 24;
    for (let k = 4; k <= AgingBucket.options.length + 4; k++) summary.getColumn(k).width = 16;

    const detail = wb.addWorksheet('Statements');
    detail.columns = [
      { header: 'Client', key: 'client', width: 28 },
      { header: 'Statement No.', key: 'no', width: 16 },
      { header: 'Detachment', key: 'det', width: 24 },
      { header: 'Period', key: 'period', width: 11 },
      { header: 'Statement date', key: 'date', width: 14 },
      { header: 'Due date', key: 'due', width: 12 },
      { header: 'Amount', key: 'total', width: 14, style: { numFmt: MONEY } },
      { header: 'Paid', key: 'paid', width: 14, style: { numFmt: MONEY } },
      { header: 'Balance', key: 'balance', width: 14, style: { numFmt: MONEY } },
      { header: 'Days past due', key: 'days', width: 13 },
      { header: 'Aging', key: 'bucket', width: 13 },
      { header: 'Status', key: 'status', width: 12 },
    ];
    detail.getRow(1).font = { bold: true };
    for (const s of rows) {
      detail.addRow({
        client: `${s.client.code} — ${s.client.name}`,
        no: s.statementNo,
        det: s.detachment?.name ?? '',
        period: s.period.code,
        date: s.statementDate,
        due: s.dueDate,
        total: Number(s.totalAmount),
        paid: Number(s.paid),
        balance: Number(s.balance),
        days: s.daysPastDue,
        bucket: s.bucket ? AGING_BUCKET_LABELS[s.bucket] : '',
        status: COLLECTION_STATUS_LABELS[s.collectionStatus],
      });
    }
    const data = Buffer.from(await wb.xlsx.writeBuffer());
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="Collection report ${asOf}.xlsx"`)
      .send(data);
  });
};
