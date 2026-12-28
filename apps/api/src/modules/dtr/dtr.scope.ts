import { DTR_REVIEW_GRANT_ROLES, DTR_UPLOAD_GRANT_ROLES, hasPermission, scopeEmpty, scopeHas, type DtrScope, type DtrScopes, type SessionUser } from '@payroll/shared';
import type { FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { prisma } from '../../infrastructure/database/prisma.js';
import { HttpError, unauthorized } from '../../core/http/index.js';

export type DtrAccess = keyof DtrScopes;

/**
 * The detachments a user has DTR Upload or DTR Review for. A role with dtr.upload (or dtr.approve)
 * has every detachment. Approver and Billing users listed as a detachment's DTR uploader upload only
 * those; Time & Expense and Billing users listed as its primary or secondary approver review only
 * those. Anyone else has none. Nobody reviews a detachment they are listed as DTR uploader of.
 */
export async function dtrScopes(user: Pick<SessionUser, 'id' | 'role'>): Promise<DtrScopes> {
  // The detachments listing the user as DTR uploader: never theirs to approve, whatever the role.
  const uploads = DTR_UPLOAD_GRANT_ROLES.includes(user.role)
    ? (await prisma.detachmentUploader.findMany({ where: { userId: user.id }, select: { detachmentId: true } })).map((u) => u.detachmentId)
    : [];
  const upload: DtrScope = hasPermission(user.role, 'dtr.upload') ? 'ALL' : uploads;
  let review: DtrScope;
  if (hasPermission(user.role, 'dtr.approve')) {
    // Every detachment, less those they upload for: another approver decides those.
    review = uploads.length
      ? (await prisma.detachment.findMany({ where: { id: { notIn: uploads } }, select: { id: true } })).map((d) => d.id)
      : 'ALL';
  } else if (DTR_REVIEW_GRANT_ROLES.includes(user.role)) {
    review = (
      await prisma.detachment.findMany({
        where: {
          OR: [{ primaryApproverId: user.id }, { secondaryApprovers: { some: { userId: user.id } } }],
          id: { notIn: uploads },
        },
        select: { id: true },
      })
    ).map((d) => d.id);
  } else {
    review = [];
  }
  return { upload, review };
}

const cache = new WeakMap<FastifyRequest, Promise<DtrScopes>>();

/** The signed-in user's DTR scopes, worked out once per request. */
export function scopesOf(req: FastifyRequest): Promise<DtrScopes> {
  if (!req.user) throw unauthorized();
  let scopes = cache.get(req);
  if (!scopes) cache.set(req, (scopes = dtrScopes(req.user)));
  return scopes;
}

export const scopeOf = async (req: FastifyRequest, access: DtrAccess) => (await scopesOf(req))[access];

const NO_ACCESS: Record<DtrAccess, string> = {
  upload: "You aren't assigned to upload DTR for any detachment.",
  review: "You aren't assigned to approve DTR for any detachment.",
};

/** Lets in only users with DTR Upload (or DTR Review) for at least one detachment. */
export const requireDtr =
  (access: DtrAccess): preHandlerAsyncHookHandler =>
  async (req) => {
    if (scopeEmpty(await scopeOf(req, access))) throw new HttpError(403, NO_ACCESS[access]);
  };

/** Refuses any detachment outside the user's scope: an unassigned detachment is closed in every way. */
export async function assertDetachments(req: FastifyRequest, access: DtrAccess, detachmentIds: Iterable<number | null>) {
  assertInScope(await scopeOf(req, access), access, detachmentIds);
}

/** Refuses any detachment outside a scope (null: one that no detachment owns, open to 'ALL' only). */
export function assertInScope(scope: DtrScope, access: DtrAccess, detachmentIds: Iterable<number | null>) {
  for (const id of detachmentIds) {
    if (id === null ? scope !== 'ALL' : !scopeHas(scope, id)) {
      throw new HttpError(403, `You aren't assigned to ${access === 'upload' ? 'upload DTR for' : 'approve DTR of'} this detachment.`);
    }
  }
}

/**
 * Narrows a filter of detachment ids to the user's scope: all of it when no filter is given, and
 * only the allowed ones of a filter. Undefined means every detachment (a user with them all).
 */
export function withinScope(scope: DtrScope, requested?: readonly number[]): number[] | undefined {
  if (scope === 'ALL') return requested?.length ? [...requested] : undefined;
  return requested?.length ? requested.filter((id) => scope.includes(id)) : [...scope];
}
