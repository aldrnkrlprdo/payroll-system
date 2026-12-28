import { AddOnRateInput, AddOnRateUpdateInput, BillingRateInput, BillingRateUpdateInput, ClientInput, DetachmentInput, DTR_REVIEW_GRANT_ROLES, DTR_UPLOAD_GRANT_ROLES, hasPermission, Role } from '@payroll/shared';
import type { ClientBillingRate, Prisma } from '@prisma/client';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { prisma } from '../../infrastructure/database/prisma.js';
import { audit } from '../../core/audit/audit.js';
import { requirePermission } from '../../core/auth/index.js';
import { deleteFromChain, editInChain, type AffectedDates } from '../../shared/effective-dating.js';
import { dayBefore, isoDate, money, todayManila, toDate } from '../../shared/format.js';
import { assertUnused, badRequest, idParam, notFound } from '../../core/http/index.js';
import { addOnScope, addOnSnapshot, assertNotIssued, fitIntoChain } from './clients.chains.js';
import { inForce } from '../gov-tables/gov-tables.repository.js';

/**
 * The roles whose users can be a detachment's approvers: those who approve every detachment's DTR
 * (Admin, Approver), and Time & Expense and Billing, who then approve only the detachments they're on.
 */
export const APPROVER_ROLES = Role.options.filter((r) => hasPermission(r, 'dtr.approve') || DTR_REVIEW_GRANT_ROLES.includes(r));
/** The roles whose users can be a detachment's DTR uploaders (the others upload every detachment's, or none). */
export const UPLOADER_ROLES = [...DTR_UPLOAD_GRANT_ROLES];
const approverSelect = { select: { id: true, fullName: true } } as const;

type Approvers = { primaryApproverId: number | null; secondaryApproverIds: number[]; dtrUploaderIds?: number[] };

/**
 * A detachment's approvers must be active users who can approve DTR, and its DTR uploaders active
 * Approver or Billing users. Nobody is both, so another approver decides what an uploader sends.
 * Users already set stay valid on edit.
 */
async function checkApprovers(db: Prisma.TransactionClient, input: Approvers, before?: Approvers & { dtrUploaderIds: number[] }) {
  const check = async (id: number | null, path: string, roles: readonly Role[], message: string) => {
    if (!id) return;
    const user = await db.user.findUnique({ where: { id }, select: { role: true, isActive: true } });
    if (!user?.isActive || !roles.includes(user.role)) throw badRequest(message, [{ path, message }]);
  };
  const approver = (id: number | null, path: string) => check(id, path, APPROVER_ROLES, 'Not a user who can approve DTR');
  if (input.primaryApproverId !== before?.primaryApproverId) await approver(input.primaryApproverId, 'primaryApproverId');
  for (const id of input.secondaryApproverIds) {
    if (!before?.secondaryApproverIds.includes(id)) await approver(id, 'secondaryApproverIds');
  }
  for (const id of input.dtrUploaderIds ?? []) {
    if (!before?.dtrUploaderIds.includes(id)) await check(id, 'dtrUploaderIds', UPLOADER_ROLES, 'Not an Approver or Billing user');
  }
  const uploaders = input.dtrUploaderIds ?? before?.dtrUploaderIds ?? [];
  const both = uploaders.filter((id) => id === input.primaryApproverId || input.secondaryApproverIds.includes(id));
  if (both.length) {
    const names = (await db.user.findMany({ where: { id: { in: both } }, select: { fullName: true } })).map((u) => u.fullName).join(', ');
    const message = `${names} ${both.length === 1 ? 'uploads' : 'upload'} this detachment's DTR, so can't also approve it`;
    throw badRequest(message, [{ path: input.dtrUploaderIds ? 'dtrUploaderIds' : 'secondaryApproverIds', message }]);
  }
}

/** A detachment with its secondary approvers and DTR uploaders as ids, as the form and the audit log have them. */
const withApproverIds = <T extends { secondaryApprovers: Array<{ userId: number }>; dtrUploaders: Array<{ userId: number }> }>({
  secondaryApprovers,
  dtrUploaders,
  ...d
}: T) => ({
  ...d,
  secondaryApproverIds: secondaryApprovers.map((a) => a.userId),
  dtrUploaderIds: dtrUploaders.map((u) => u.userId),
});

type DetachmentData = z.output<typeof DetachmentInput>;

/** Adds a detachment to a client. */
export async function createDetachment(tx: Prisma.TransactionClient, req: FastifyRequest, clientId: number, input: DetachmentData) {
  await checkApprovers(tx, input);
  const { secondaryApproverIds, dtrUploaderIds = [], ...fields } = input;
  const created = withApproverIds(
    await tx.detachment.create({
      data: {
        ...fields,
        name: input.name.toUpperCase(),
        clientId,
        secondaryApprovers: { create: secondaryApproverIds.map((userId) => ({ userId })) },
        dtrUploaders: { create: dtrUploaderIds.map((userId) => ({ userId })) },
      },
      include: { secondaryApprovers: true, dtrUploaders: true },
    }),
  );
  await audit(tx, req, { action: 'detachment.create', entity: 'detachment', entityId: created.id, after: created });
  return created;
}

/** Saves a detachment's form. */
export async function updateDetachment(tx: Prisma.TransactionClient, req: FastifyRequest, id: number, input: DetachmentData) {
  const found = await tx.detachment.findUnique({ where: { id }, include: { secondaryApprovers: true, dtrUploaders: true } });
  if (!found) throw notFound('Detachment');
  const before = withApproverIds(found);
  await checkApprovers(tx, input, before);
  const { secondaryApproverIds, dtrUploaderIds, ...fields } = input;
  const updated = withApproverIds(
    await tx.detachment.update({
      where: { id },
      data: {
        ...fields,
        name: input.name.toUpperCase(),
        secondaryApprovers: { deleteMany: {}, create: secondaryApproverIds.map((userId) => ({ userId })) },
        ...(dtrUploaderIds ? { dtrUploaders: { deleteMany: {}, create: dtrUploaderIds.map((userId) => ({ userId })) } } : {}),
      },
      include: { secondaryApprovers: true, dtrUploaders: true },
    }),
  );
  await audit(tx, req, { action: 'detachment.update', entity: 'detachment', entityId: id, before, after: updated });
  return updated;
}

export const clientRoutes: FastifyPluginAsync = async (app) => {
  const canRead = requirePermission('clients.read');
  const canWrite = requirePermission('clients.write');

  app.get('/clients', { preHandler: canRead }, async () => {
    const clients = await prisma.client.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { detachments: { where: { isActive: true } } } } },
    });
    return clients.map(({ _count, ...c }) => ({ ...c, activeDetachments: _count.detachments }));
  });

  /** Active users who can approve DTR: the choices for a detachment's approvers. */
  app.get('/detachment-approvers', { preHandler: canRead }, async () =>
    prisma.user.findMany({ where: { isActive: true, role: { in: APPROVER_ROLES } }, select: { id: true, fullName: true, username: true, role: true }, orderBy: { fullName: 'asc' } }),
  );

  /** Active Approver and Billing users: the choices for a detachment's DTR uploaders. */
  app.get('/detachment-uploaders', { preHandler: canRead }, async () =>
    prisma.user.findMany({ where: { isActive: true, role: { in: UPLOADER_ROLES } }, select: { id: true, fullName: true, username: true, role: true }, orderBy: { fullName: 'asc' } }),
  );

  app.get('/clients/:id', { preHandler: canRead }, async (req) => {
    const id = idParam(req.params);
    const client = await prisma.client.findUnique({
      where: { id },
      include: {
        detachments: {
          orderBy: { name: 'asc' },
          include: {
            minimumWages: { where: inForce(todayManila()), orderBy: { effectiveFrom: 'desc' }, take: 1 },
            primaryApprover: approverSelect,
            secondaryApprovers: { select: { user: approverSelect }, orderBy: { user: { fullName: 'asc' } } },
            dtrUploaders: { select: { user: approverSelect }, orderBy: { user: { fullName: 'asc' } } },
            _count: { select: { assignments: { where: { endDate: null } } } },
          },
        },
      },
    });
    if (!client) throw notFound('Client');
    return {
      ...client,
      detachments: client.detachments.map(({ _count, minimumWages, secondaryApprovers, dtrUploaders, ...d }) => ({
        ...d,
        secondaryApprovers: secondaryApprovers.map((a) => a.user),
        secondaryApproverIds: secondaryApprovers.map((a) => a.user.id),
        dtrUploaders: dtrUploaders.map((u) => u.user),
        dtrUploaderIds: dtrUploaders.map((u) => u.user.id),
        minimumWage: money(minimumWages[0]?.dailyRate),
        deployedGuards: _count.assignments,
      })),
    };
  });

  app.post('/clients', { preHandler: canWrite }, async (req, reply) => {
    const input = ClientInput.parse(req.body);
    const client = await prisma.$transaction(async (tx) => {
      const created = await tx.client.create({ data: input });
      await audit(tx, req, { action: 'client.create', entity: 'client', entityId: created.id, after: created });
      return created;
    });
    return reply.status(201).send(client);
  });

  app.put('/clients/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    const input = ClientInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const before = await tx.client.findUnique({ where: { id } });
      if (!before) throw notFound('Client');
      const updated = await tx.client.update({ where: { id }, data: input });
      await audit(tx, req, { action: 'client.update', entity: 'client', entityId: id, before, after: updated });
      return updated;
    });
  });

  /** Removes a client added by mistake, with its billing rates. One already in use is marked inactive instead. */
  app.delete('/clients/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const found = await tx.client.findUnique({ where: { id }, include: { _count: { select: { detachments: true, statements: true, payments: true } } } });
      if (!found) throw notFound('Client');
      const { _count, ...before } = found;
      assertUnused(before.code, { detachments: _count.detachments, 'billing statements': _count.statements, payments: _count.payments }, 'Mark it inactive instead.');
      const rates = await tx.clientBillingRate.deleteMany({ where: { clientId: id } });
      const addOns = await tx.clientAddOnRate.deleteMany({ where: { clientId: id } });
      await tx.client.delete({ where: { id } });
      await audit(tx, req, { action: 'client.delete', entity: 'client', entityId: id, before: { ...before, billingRatesRemoved: rates.count, addOnRatesRemoved: addOns.count } });
      return { id };
    });
  });

  // ─── Detachments ──────────────────────────────────────────────────────────

  app.post('/clients/:id/detachments', { preHandler: canWrite }, async (req, reply) => {
    const clientId = idParam(req.params);
    const input = DetachmentInput.parse(req.body);
    const detachment = await prisma.$transaction(async (tx) => {
      if (!(await tx.client.findUnique({ where: { id: clientId } }))) throw notFound('Client');
      return createDetachment(tx, req, clientId, input);
    });
    return reply.status(201).send(detachment);
  });

  app.put('/detachments/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    const input = DetachmentInput.parse(req.body);
    return prisma.$transaction((tx) => updateDetachment(tx, req, id, input));
  });

  /** Removes a detachment added by mistake, with its billing and add-on rates. One already in use is marked inactive instead. */
  app.delete('/detachments/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const found = await tx.detachment.findUnique({
        where: { id },
        include: { _count: { select: { assignments: true, dtrImports: true, dtrEntries: true, payrollLines: true, statements: true } } },
      });
      if (!found) throw notFound('Detachment');
      const { _count, ...before } = found;
      assertUnused(
        before.name,
        {
          'guards deployed (now or before)': _count.assignments,
          'DTR uploads': _count.dtrImports + _count.dtrEntries,
          'payroll records': _count.payrollLines,
          'billing statements': _count.statements,
        },
        'Mark it inactive instead.',
      );
      const rates = await tx.clientBillingRate.deleteMany({ where: { detachmentId: id } });
      const addOns = await tx.clientAddOnRate.deleteMany({ where: { detachmentId: id } });
      await tx.detachment.delete({ where: { id } });
      await audit(tx, req, { action: 'detachment.delete', entity: 'detachment', entityId: id, before: { ...before, billingRatesRemoved: rates.count, addOnRatesRemoved: addOns.count } });
      return { id };
    });
  });

  // ─── Billing rates (effective-dated) ──────────────────────────────────────

  app.get('/clients/:id/billing-rates', { preHandler: canRead }, async (req) => {
    const clientId = idParam(req.params);
    const rates = await prisma.clientBillingRate.findMany({
      where: { clientId },
      orderBy: [{ effectiveTo: { sort: 'desc', nulls: 'first' } }, { detachmentId: 'asc' }, { positionId: 'asc' }, { category: 'asc' }],
      include: { detachment: { select: { name: true } }, position: { select: { name: true } } },
    });
    return rates.map((r) => ({
      id: r.id,
      detachment: r.detachment?.name ?? null,
      detachmentId: r.detachmentId,
      position: r.position?.name ?? null,
      positionId: r.positionId,
      category: r.category,
      wageRate: money(r.wageRate),
      agencyFeeRate: money(r.agencyFeeRate),
      effectiveFrom: isoDate(r.effectiveFrom),
      effectiveTo: isoDate(r.effectiveTo),
    }));
  });

  /** Adds a rate. The rate it supersedes (same client, detachment, position, category) is ended the day before. */
  app.post('/clients/:id/billing-rates', { preHandler: canWrite }, async (req, reply) => {
    const clientId = idParam(req.params);
    const input = BillingRateInput.parse(req.body);
    const rate = await prisma.$transaction(async (tx) => {
      const scope = {
        clientId,
        detachmentId: input.detachmentId ?? null,
        positionId: input.positionId ?? null,
        category: input.category,
      };
      const current = await tx.clientBillingRate.findFirst({ where: { ...scope, effectiveTo: null } });
      if (current) {
        await tx.clientBillingRate.update({ where: { id: current.id }, data: { effectiveTo: toDate(dayBefore(input.effectiveFrom)) } });
      }
      const created = await tx.clientBillingRate.create({
        data: { ...scope, wageRate: input.wageRate, agencyFeeRate: input.agencyFeeRate, effectiveFrom: toDate(input.effectiveFrom)! },
      });
      await audit(tx, req, { action: 'billingRate.create', entity: 'client_billing_rate', entityId: created.id, before: current, after: created });
      return created;
    });
    return reply.status(201).send(rate);
  });

  // Corrections. A rate that an issued statement was billed at stays as it is; a change to it is a new rate.

  app.put('/billing-rates/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    const input = BillingRateUpdateInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const current = await tx.clientBillingRate.findUnique({ where: { id } });
      if (!current) throw notFound('Billing rate');
      const before = await editInChain(
        {
          label: 'billing rate',
          chain: await tx.clientBillingRate.findMany({ where: rateScope(current) }),
          id,
          guard: (dates) => assertNotIssued(tx, current, dates, 'rate'),
          setEnd: (prevId, effectiveTo) => tx.clientBillingRate.update({ where: { id: prevId }, data: { effectiveTo } }),
        },
        input.effectiveFrom,
      );
      const row = await tx.clientBillingRate.update({
        where: { id },
        data: { wageRate: input.wageRate, agencyFeeRate: input.agencyFeeRate, effectiveFrom: toDate(input.effectiveFrom)! },
      });
      await audit(tx, req, { action: 'billingRate.update', entity: 'client_billing_rate', entityId: id, before, after: row });
      return { id };
    });
  });

  app.delete('/billing-rates/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const current = await tx.clientBillingRate.findUnique({ where: { id } });
      if (!current) throw notFound('Billing rate');
      const before = await deleteFromChain({
        label: 'billing rate',
        chain: await tx.clientBillingRate.findMany({ where: rateScope(current) }),
        id,
        guard: (dates) => assertNotIssued(tx, current, dates, 'rate'),
        setEnd: (prevId, effectiveTo) => tx.clientBillingRate.update({ where: { id: prevId }, data: { effectiveTo } }),
      });
      await tx.clientBillingRate.delete({ where: { id } });
      await audit(tx, req, { action: 'billingRate.delete', entity: 'client_billing_rate', entityId: id, before });
      return { id };
    });
  });

  // ─── Add-on rates (effective-dated) ───────────────────────────────────────
  // A client's contract terms that change its bill, e.g. 7% off total confirmed hours. Statements take
  // them when billing is generated; a statement keeps a copy, so later edits apply on regeneration only.

  app.get('/clients/:id/add-on-rates', { preHandler: canRead }, async (req) => {
    const clientId = idParam(req.params);
    const rows = await prisma.clientAddOnRate.findMany({
      where: { clientId },
      orderBy: [{ effectiveTo: { sort: 'desc', nulls: 'first' } }, { detachmentId: 'asc' }, { appliesTo: 'asc' }, { effectiveFrom: 'desc' }],
      include: { detachment: { select: { name: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      detachmentId: r.detachmentId,
      detachment: r.detachment?.name ?? null,
      name: r.name,
      appliesTo: r.appliesTo,
      type: r.type,
      percent: r.percent.toFixed(2),
      effectiveFrom: isoDate(r.effectiveFrom),
      effectiveTo: isoDate(r.effectiveTo),
      isActive: r.isActive,
    }));
  });

  /** Adds an add-on rate; it ends the one before it (same client, detachment and field) the day before. */
  app.post('/clients/:id/add-on-rates', { preHandler: canWrite }, async (req, reply) => {
    const clientId = idParam(req.params);
    const input = AddOnRateInput.parse(req.body);
    const row = await prisma.$transaction(async (tx) => {
      if (!(await tx.client.findUnique({ where: { id: clientId } }))) throw notFound('Client');
      const detachmentId = input.detachmentId ?? null;
      await assertDetachmentOf(tx, clientId, detachmentId);
      const scope = { clientId, detachmentId, appliesTo: input.appliesTo };
      const effectiveTo = await fitIntoChain(tx, scope, input.effectiveFrom, null);
      const created = await tx.clientAddOnRate.create({
        data: { ...scope, name: input.name, type: input.type, percent: input.percent, effectiveFrom: toDate(input.effectiveFrom)!, effectiveTo, isActive: input.isActive },
        include: { detachment: { select: { name: true } } },
      });
      await audit(tx, req, { action: 'addOnRate.create', entity: 'client_add_on_rate', entityId: created.id, after: addOnSnapshot(created) });
      return created;
    });
    return reply.status(201).send({ id: row.id });
  });

  /**
   * Corrects an add-on rate. Its name and status can always change; its terms, dates and detachment
   * only while no issued statement used it.
   */
  app.put('/add-on-rates/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    const input = AddOnRateUpdateInput.parse(req.body);
    return prisma.$transaction(async (tx) => {
      const current = await tx.clientAddOnRate.findUnique({ where: { id }, include: { detachment: { select: { name: true } } } });
      if (!current) throw notFound('Add-on rate');
      const detachmentId = input.detachmentId ?? null;
      await assertDetachmentOf(tx, current.clientId, detachmentId);
      const change = {
        label: 'add-on rate',
        chain: await tx.clientAddOnRate.findMany({ where: addOnScope(current) }),
        id,
        guard: (dates: AffectedDates) => assertNotIssued(tx, current, dates, 'add-on rate'),
        setEnd: (prevId: number, effectiveTo: Date | null) => tx.clientAddOnRate.update({ where: { id: prevId }, data: { effectiveTo } }),
      };
      const data: Prisma.ClientAddOnRateUncheckedUpdateInput = { name: input.name, isActive: input.isActive };
      if (detachmentId !== current.detachmentId) {
        // Moves to another detachment's chain: leaves this one as a deletion would, joins the other as an addition.
        await deleteFromChain(change);
        const scope = { clientId: current.clientId, detachmentId, appliesTo: current.appliesTo };
        Object.assign(data, { detachmentId, effectiveTo: await fitIntoChain(tx, scope, input.effectiveFrom, id) });
        Object.assign(data, { type: input.type, percent: input.percent, effectiveFrom: toDate(input.effectiveFrom)! });
      } else if (input.type !== current.type || Number(input.percent) !== Number(current.percent) || input.effectiveFrom !== isoDate(current.effectiveFrom)) {
        await editInChain(change, input.effectiveFrom);
        Object.assign(data, { type: input.type, percent: input.percent, effectiveFrom: toDate(input.effectiveFrom)! });
      }
      const row = await tx.clientAddOnRate.update({ where: { id }, data, include: { detachment: { select: { name: true } } } });
      await audit(tx, req, { action: 'addOnRate.update', entity: 'client_add_on_rate', entityId: id, before: addOnSnapshot(current), after: addOnSnapshot(row) });
      return { id };
    });
  });

  app.delete('/add-on-rates/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return prisma.$transaction(async (tx) => {
      const current = await tx.clientAddOnRate.findUnique({ where: { id }, include: { detachment: { select: { name: true } } } });
      if (!current) throw notFound('Add-on rate');
      await deleteFromChain({
        label: 'add-on rate',
        chain: await tx.clientAddOnRate.findMany({ where: addOnScope(current) }),
        id,
        guard: (dates) => assertNotIssued(tx, current, dates, 'add-on rate'),
        setEnd: (prevId, effectiveTo) => tx.clientAddOnRate.update({ where: { id: prevId }, data: { effectiveTo } }),
      });
      await tx.clientAddOnRate.delete({ where: { id } });
      await audit(tx, req, { action: 'addOnRate.delete', entity: 'client_add_on_rate', entityId: id, before: addOnSnapshot(current) });
      return { id };
    });
  });
};

/** The rates that follow one another: same client, detachment, position and hour category. */
const rateScope = (r: ClientBillingRate) => ({ clientId: r.clientId, detachmentId: r.detachmentId, positionId: r.positionId, category: r.category });

/** Refuses a detachment that isn't the client's. Null (all detachments) is always fine. */
async function assertDetachmentOf(tx: Prisma.TransactionClient, clientId: number, detachmentId: number | null) {
  if (detachmentId === null) return;
  if (!(await tx.detachment.findFirst({ where: { id: detachmentId, clientId }, select: { id: true } }))) {
    const message = "Pick one of this client's detachments";
    throw badRequest(message, [{ path: 'detachmentId', message }]);
  }
}
