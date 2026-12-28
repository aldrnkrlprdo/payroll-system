import type { ClientBillingRate, Prisma, Role } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';
import { inForce } from '../gov-tables/gov-tables.loader.js';

const userChoice = { id: true, fullName: true, username: true, role: true } as const;
const approverSelect = { select: { id: true, fullName: true } } as const;
const withApprovers = { secondaryApprovers: true, dtrUploaders: true } as const;
const withDetachmentName = { detachment: { select: { name: true } } } as const;

/** The rates that follow one another: same client, detachment, position and hour category. */
export const rateScope = (r: ClientBillingRate) => ({ clientId: r.clientId, detachmentId: r.detachmentId, positionId: r.positionId, category: r.category });

export const clientsRepository = {
  // ─── Clients ──────────────────────────────────────────────────────────────
  list: (db: Db) => db.client.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { detachments: { where: { isActive: true } } } } } }),

  /** A client with its detachments, each with the minimum wage in force on the day and its approvers. */
  detail: (db: Db, id: number, today: string) =>
    db.client.findUnique({
      where: { id },
      include: {
        detachments: {
          orderBy: { name: 'asc' },
          include: {
            minimumWages: { where: inForce(today), orderBy: { effectiveFrom: 'desc' }, take: 1 },
            primaryApprover: approverSelect,
            secondaryApprovers: { select: { user: approverSelect }, orderBy: { user: { fullName: 'asc' } } },
            dtrUploaders: { select: { user: approverSelect }, orderBy: { user: { fullName: 'asc' } } },
            _count: { select: { assignments: { where: { endDate: null } } } },
          },
        },
      },
    }),

  find: (db: Db, id: number) => db.client.findUnique({ where: { id } }),
  findOrThrow: (db: Db, id: number) => db.client.findUniqueOrThrow({ where: { id } }),
  findAll: (db: Db) => db.client.findMany(),
  codes: (db: Db) => db.client.findMany({ select: { id: true, code: true } }),
  create: (db: Db, data: Prisma.ClientCreateInput) => db.client.create({ data }),
  update: (db: Db, id: number, data: Prisma.ClientUpdateInput) => db.client.update({ where: { id }, data }),
  withUsage: (db: Db, id: number) => db.client.findUnique({ where: { id }, include: { _count: { select: { detachments: true, statements: true, payments: true } } } }),
  /** Deletes the client with its billing and add-on rates; how many rates went with it. */
  async delete(db: Db, id: number) {
    const rates = await db.clientBillingRate.deleteMany({ where: { clientId: id } });
    const addOns = await db.clientAddOnRate.deleteMany({ where: { clientId: id } });
    await db.client.delete({ where: { id } });
    return { billingRatesRemoved: rates.count, addOnRatesRemoved: addOns.count };
  },
  /** For the bulk upload template: every client with its detachments and their secondary approvers. */
  withDetachments: (db: Db) =>
    db.client.findMany({ orderBy: { code: 'asc' }, include: { detachments: { orderBy: { name: 'asc' }, include: { secondaryApprovers: { select: { userId: true } } } } } }),

  // ─── Users ────────────────────────────────────────────────────────────────
  activeUsersIn: (db: Db, roles: readonly Role[]) =>
    db.user.findMany({ where: { isActive: true, role: { in: [...roles] } }, select: userChoice, orderBy: { fullName: 'asc' } }),
  allUsers: (db: Db) => db.user.findMany({ select: { id: true, fullName: true, username: true, role: true, isActive: true }, orderBy: { fullName: 'asc' } }),
  userRole: (db: Db, id: number) => db.user.findUnique({ where: { id }, select: { role: true, isActive: true } }),
  userNames: async (db: Db, ids: number[]) => (await db.user.findMany({ where: { id: { in: ids } }, select: { fullName: true } })).map((u) => u.fullName),

  // ─── Detachments ──────────────────────────────────────────────────────────
  detachmentsOnFile: (db: Db) => db.detachment.findMany({ include: { client: { select: { code: true } }, secondaryApprovers: true } }),
  detachmentWithApprovers: (db: Db, id: number) => db.detachment.findUnique({ where: { id }, include: withApprovers }),
  createDetachment: (db: Db, data: Prisma.DetachmentUncheckedCreateInput) => db.detachment.create({ data, include: withApprovers }),
  updateDetachment: (db: Db, id: number, data: Prisma.DetachmentUncheckedUpdateInput) => db.detachment.update({ where: { id }, data, include: withApprovers }),
  detachmentWithUsage: (db: Db, id: number) =>
    db.detachment.findUnique({ where: { id }, include: { _count: { select: { assignments: true, dtrImports: true, dtrEntries: true, payrollLines: true, statements: true } } } }),
  /** Deletes the detachment with its billing and add-on rates; how many rates went with it. */
  async deleteDetachment(db: Db, id: number) {
    const rates = await db.clientBillingRate.deleteMany({ where: { detachmentId: id } });
    const addOns = await db.clientAddOnRate.deleteMany({ where: { detachmentId: id } });
    await db.detachment.delete({ where: { id } });
    return { billingRatesRemoved: rates.count, addOnRatesRemoved: addOns.count };
  },
  isDetachmentOf: async (db: Db, clientId: number, id: number) => (await db.detachment.findFirst({ where: { id, clientId }, select: { id: true } })) !== null,

  // ─── Billing rates ────────────────────────────────────────────────────────
  billingRates: (db: Db, clientId: number) =>
    db.clientBillingRate.findMany({
      where: { clientId },
      orderBy: [{ effectiveTo: { sort: 'desc', nulls: 'first' } }, { detachmentId: 'asc' }, { positionId: 'asc' }, { category: 'asc' }],
      include: { detachment: { select: { name: true } }, position: { select: { name: true } } },
    }),
  billingRate: (db: Db, id: number) => db.clientBillingRate.findUnique({ where: { id } }),
  currentBillingRate: (db: Db, scope: Prisma.ClientBillingRateWhereInput) => db.clientBillingRate.findFirst({ where: { ...scope, effectiveTo: null } }),
  billingRateChain: (db: Db, rate: ClientBillingRate) => db.clientBillingRate.findMany({ where: rateScope(rate) }),
  setBillingRateEnd: (db: Db, id: number, effectiveTo: Date | null) => db.clientBillingRate.update({ where: { id }, data: { effectiveTo } }),
  createBillingRate: (db: Db, data: Prisma.ClientBillingRateUncheckedCreateInput) => db.clientBillingRate.create({ data }),
  updateBillingRate: (db: Db, id: number, data: Prisma.ClientBillingRateUncheckedUpdateInput) => db.clientBillingRate.update({ where: { id }, data }),
  deleteBillingRate: (db: Db, id: number) => db.clientBillingRate.delete({ where: { id } }),

  // ─── Add-on rates ─────────────────────────────────────────────────────────
  addOns: (db: Db, clientId: number) =>
    db.clientAddOnRate.findMany({
      where: { clientId },
      orderBy: [{ effectiveTo: { sort: 'desc', nulls: 'first' } }, { detachmentId: 'asc' }, { appliesTo: 'asc' }, { effectiveFrom: 'desc' }],
      include: withDetachmentName,
    }),
  addOn: (db: Db, id: number) => db.clientAddOnRate.findUnique({ where: { id }, include: withDetachmentName }),
  addOnChain: (db: Db, where: Prisma.ClientAddOnRateWhereInput) => db.clientAddOnRate.findMany({ where }),
  setAddOnEnd: (db: Db, id: number, effectiveTo: Date | null) => db.clientAddOnRate.update({ where: { id }, data: { effectiveTo } }),
  createAddOn: (db: Db, data: Prisma.ClientAddOnRateUncheckedCreateInput) => db.clientAddOnRate.create({ data, include: withDetachmentName }),
  updateAddOn: (db: Db, id: number, data: Prisma.ClientAddOnRateUncheckedUpdateInput) => db.clientAddOnRate.update({ where: { id }, data, include: withDetachmentName }),
  deleteAddOn: (db: Db, id: number) => db.clientAddOnRate.delete({ where: { id } }),
};

export type ClientsRepository = typeof clientsRepository;
