import type { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../../infrastructure/database/prisma.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Whether the request recorded an audit entry. */
    audited: boolean;
  }
}

type Db = Prisma.TransactionClient | typeof prisma;

const CHANGES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Who made a change. A Fastify request satisfies it, so routes pass `req`; services and jobs
 * can pass a plain object (or null for system changes) without depending on the HTTP layer.
 */
export interface AuditActor {
  user?: { id: number } | null;
  ip?: string | null;
  /** Set when the change recorded an audit entry, so the safety-net hook skips it. */
  audited?: boolean;
}

export interface AuditEntry {
  action: string;
  entity: string;
  entityId?: string | number | null;
  before?: unknown;
  after?: unknown;
}

/** Converts Decimal/Date/BigInt values so the snapshot can be stored as JSON. */
function toJson(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  ) as Prisma.InputJsonValue;
}

/** Records an audit entry. Pass the transaction client so the entry commits with the change. */
export async function audit(db: Db, req: AuditActor | null, entry: AuditEntry) {
  if (req) req.audited = true;
  await db.auditLog.create({
    data: {
      userId: req?.user?.id ?? null,
      ip: req?.ip ?? null,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId === undefined || entry.entityId === null ? null : String(entry.entityId),
      before: toJson(entry.before),
      after: toJson(entry.after),
    },
  });
}

/**
 * Every change is audited by its route. As a safety net, a successful change whose route recorded
 * nothing is still logged, by method and route, so no change goes unrecorded.
 */
export function registerAuditHook(app: FastifyInstance) {
  app.decorateRequest('audited', false);
  app.addHook('onResponse', async (req, reply) => {
    if (req.audited || !req.user || !CHANGES.has(req.method) || reply.statusCode >= 400) return;
    try {
      await audit(prisma, req, { action: `request.${req.method.toLowerCase()}`, entity: 'request', after: { route: `${req.method} ${req.routeOptions.url}` } });
    } catch (err) {
      req.log.error({ err }, 'could not audit request');
    }
  });
}

/** Lists the keys whose values differ between two flat objects. */
export function changedKeys(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
}
