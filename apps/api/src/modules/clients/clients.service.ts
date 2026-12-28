import { AddOnRateInput, AddOnRateUpdateInput, BillingRateInput, BillingRateUpdateInput, ClientInput } from '@payroll/shared';
import type { Prisma } from '@prisma/client';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { assertUnused, badRequest, notFound } from '../../core/http/index.js';
import type { Db, Transaction } from '../../infrastructure/database/prisma.js';
import { deleteFromChain, editInChain, type AffectedDates } from '../../shared/effective-dating.js';
import { dayBefore, isoDate, money, todayManila, toDate } from '../../shared/format.js';
import { addOnScope, addOnSnapshot, assertNotIssued, fitIntoChain } from './clients.chains.js';
import { APPROVER_ROLES, createDetachment, updateDetachment, UPLOADER_ROLES, type DetachmentData } from './clients.detachments.js';
import type { ClientsRepository } from './clients.repository.js';

interface Deps {
  db: Db;
  repo: ClientsRepository;
  transaction: Transaction;
}

type Parsed<T extends { parse: (v: unknown) => unknown }> = ReturnType<T['parse']>;

export function createClientsService({ db, repo, transaction }: Deps) {
  /** Refuses a detachment that isn't the client's. Null (all detachments) is always fine. */
  async function assertDetachmentOf(tx: Db, clientId: number, detachmentId: number | null) {
    if (detachmentId === null) return;
    if (!(await repo.isDetachmentOf(tx, clientId, detachmentId))) {
      const message = "Pick one of this client's detachments";
      throw badRequest(message, [{ path: 'detachmentId', message }]);
    }
  }

  return {
    // ─── Clients ────────────────────────────────────────────────────────────

    list: async () => (await repo.list(db)).map(({ _count, ...c }) => ({ ...c, activeDetachments: _count.detachments })),

    /** Active users who can approve DTR: the choices for a detachment's approvers. */
    approverChoices: () => repo.activeUsersIn(db, APPROVER_ROLES),
    /** Active Approver and Billing users: the choices for a detachment's DTR uploaders. */
    uploaderChoices: () => repo.activeUsersIn(db, UPLOADER_ROLES),

    async get(id: number) {
      const client = await repo.detail(db, id, todayManila());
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
    },

    create: (actor: AuditActor, input: Parsed<typeof ClientInput>) =>
      transaction(async (tx) => {
        const created = await repo.create(tx, input);
        await audit(tx, actor, { action: 'client.create', entity: 'client', entityId: created.id, after: created });
        return created;
      }),

    update: (actor: AuditActor, id: number, input: Parsed<typeof ClientInput>) =>
      transaction(async (tx) => {
        const before = await repo.find(tx, id);
        if (!before) throw notFound('Client');
        const updated = await repo.update(tx, id, input);
        await audit(tx, actor, { action: 'client.update', entity: 'client', entityId: id, before, after: updated });
        return updated;
      }),

    /** Removes a client added by mistake, with its billing rates. One already in use is marked inactive instead. */
    remove: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const found = await repo.withUsage(tx, id);
        if (!found) throw notFound('Client');
        const { _count, ...before } = found;
        assertUnused(before.code, { detachments: _count.detachments, 'billing statements': _count.statements, payments: _count.payments }, 'Mark it inactive instead.');
        const removed = await repo.delete(tx, id);
        await audit(tx, actor, { action: 'client.delete', entity: 'client', entityId: id, before: { ...before, ...removed } });
        return { id };
      }),

    // ─── Detachments ────────────────────────────────────────────────────────

    addDetachment: (actor: AuditActor, clientId: number, input: DetachmentData) =>
      transaction(async (tx) => {
        if (!(await repo.find(tx, clientId))) throw notFound('Client');
        return createDetachment(tx, actor, clientId, input);
      }),

    updateDetachment: (actor: AuditActor, id: number, input: DetachmentData) => transaction((tx) => updateDetachment(tx, actor, id, input)),

    /** Removes a detachment added by mistake, with its billing and add-on rates. One already in use is marked inactive instead. */
    removeDetachment: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const found = await repo.detachmentWithUsage(tx, id);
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
        const removed = await repo.deleteDetachment(tx, id);
        await audit(tx, actor, { action: 'detachment.delete', entity: 'detachment', entityId: id, before: { ...before, ...removed } });
        return { id };
      }),

    // ─── Billing rates (effective-dated) ────────────────────────────────────

    async billingRates(clientId: number) {
      return (await repo.billingRates(db, clientId)).map((r) => ({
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
    },

    /** Adds a rate. The rate it supersedes (same client, detachment, position, category) is ended the day before. */
    addBillingRate: (actor: AuditActor, clientId: number, input: Parsed<typeof BillingRateInput>) =>
      transaction(async (tx) => {
        const scope = { clientId, detachmentId: input.detachmentId ?? null, positionId: input.positionId ?? null, category: input.category };
        const current = await repo.currentBillingRate(tx, scope);
        if (current) await repo.setBillingRateEnd(tx, current.id, toDate(dayBefore(input.effectiveFrom)));
        const created = await repo.createBillingRate(tx, { ...scope, wageRate: input.wageRate, agencyFeeRate: input.agencyFeeRate, effectiveFrom: toDate(input.effectiveFrom)! });
        await audit(tx, actor, { action: 'billingRate.create', entity: 'client_billing_rate', entityId: created.id, before: current, after: created });
        return created;
      }),

    // Corrections. A rate that an issued statement was billed at stays as it is; a change to it is a new rate.

    updateBillingRate: (actor: AuditActor, id: number, input: Parsed<typeof BillingRateUpdateInput>) =>
      transaction(async (tx) => {
        const current = await repo.billingRate(tx, id);
        if (!current) throw notFound('Billing rate');
        const before = await editInChain(
          {
            label: 'billing rate',
            chain: await repo.billingRateChain(tx, current),
            id,
            guard: (dates) => assertNotIssued(tx, current, dates, 'rate'),
            setEnd: (prevId, effectiveTo) => repo.setBillingRateEnd(tx, prevId, effectiveTo),
          },
          input.effectiveFrom,
        );
        const row = await repo.updateBillingRate(tx, id, { wageRate: input.wageRate, agencyFeeRate: input.agencyFeeRate, effectiveFrom: toDate(input.effectiveFrom)! });
        await audit(tx, actor, { action: 'billingRate.update', entity: 'client_billing_rate', entityId: id, before, after: row });
        return { id };
      }),

    removeBillingRate: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const current = await repo.billingRate(tx, id);
        if (!current) throw notFound('Billing rate');
        const before = await deleteFromChain({
          label: 'billing rate',
          chain: await repo.billingRateChain(tx, current),
          id,
          guard: (dates) => assertNotIssued(tx, current, dates, 'rate'),
          setEnd: (prevId, effectiveTo) => repo.setBillingRateEnd(tx, prevId, effectiveTo),
        });
        await repo.deleteBillingRate(tx, id);
        await audit(tx, actor, { action: 'billingRate.delete', entity: 'client_billing_rate', entityId: id, before });
        return { id };
      }),

    // ─── Add-on rates (effective-dated) ─────────────────────────────────────
    // A client's contract terms that change its bill, e.g. 7% off total confirmed hours. Statements take
    // them when billing is generated; a statement keeps a copy, so later edits apply on regeneration only.

    async addOns(clientId: number) {
      return (await repo.addOns(db, clientId)).map((r) => ({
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
    },

    /** Adds an add-on rate; it ends the one before it (same client, detachment and field) the day before. */
    addAddOn: (actor: AuditActor, clientId: number, input: Parsed<typeof AddOnRateInput>) =>
      transaction(async (tx) => {
        if (!(await repo.find(tx, clientId))) throw notFound('Client');
        const detachmentId = input.detachmentId ?? null;
        await assertDetachmentOf(tx, clientId, detachmentId);
        const scope = { clientId, detachmentId, appliesTo: input.appliesTo };
        const effectiveTo = await fitIntoChain(tx, scope, input.effectiveFrom, null);
        const created = await repo.createAddOn(tx, {
          ...scope,
          name: input.name,
          type: input.type,
          percent: input.percent,
          effectiveFrom: toDate(input.effectiveFrom)!,
          effectiveTo,
          isActive: input.isActive,
        });
        await audit(tx, actor, { action: 'addOnRate.create', entity: 'client_add_on_rate', entityId: created.id, after: addOnSnapshot(created) });
        return { id: created.id };
      }),

    /**
     * Corrects an add-on rate. Its name and status can always change; its terms, dates and detachment
     * only while no issued statement used it.
     */
    updateAddOn: (actor: AuditActor, id: number, input: Parsed<typeof AddOnRateUpdateInput>) =>
      transaction(async (tx) => {
        const current = await repo.addOn(tx, id);
        if (!current) throw notFound('Add-on rate');
        const detachmentId = input.detachmentId ?? null;
        await assertDetachmentOf(tx, current.clientId, detachmentId);
        const change = {
          label: 'add-on rate',
          chain: await repo.addOnChain(tx, addOnScope(current)),
          id,
          guard: (dates: AffectedDates) => assertNotIssued(tx, current, dates, 'add-on rate'),
          setEnd: (prevId: number, effectiveTo: Date | null) => repo.setAddOnEnd(tx, prevId, effectiveTo),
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
        const row = await repo.updateAddOn(tx, id, data);
        await audit(tx, actor, { action: 'addOnRate.update', entity: 'client_add_on_rate', entityId: id, before: addOnSnapshot(current), after: addOnSnapshot(row) });
        return { id };
      }),

    removeAddOn: (actor: AuditActor, id: number) =>
      transaction(async (tx) => {
        const current = await repo.addOn(tx, id);
        if (!current) throw notFound('Add-on rate');
        await deleteFromChain({
          label: 'add-on rate',
          chain: await repo.addOnChain(tx, addOnScope(current)),
          id,
          guard: (dates) => assertNotIssued(tx, current, dates, 'add-on rate'),
          setEnd: (prevId, effectiveTo) => repo.setAddOnEnd(tx, prevId, effectiveTo),
        });
        await repo.deleteAddOn(tx, id);
        await audit(tx, actor, { action: 'addOnRate.delete', entity: 'client_add_on_rate', entityId: id, before: addOnSnapshot(current) });
        return { id };
      }),
  };
}

export type ClientsService = ReturnType<typeof createClientsService>;
