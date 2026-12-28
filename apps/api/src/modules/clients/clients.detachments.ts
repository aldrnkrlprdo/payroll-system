import { DetachmentInput, DTR_REVIEW_GRANT_ROLES, DTR_UPLOAD_GRANT_ROLES, hasPermission, Role } from '@payroll/shared';
import type { z } from 'zod';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { badRequest, notFound } from '../../core/http/index.js';
import type { Db } from '../../infrastructure/database/prisma.js';
import { clientsRepository as repo } from './clients.repository.js';

// A detachment's form, saved from the Clients page and from the bulk upload, with its approver rules.

/**
 * The roles whose users can be a detachment's approvers: those who approve every detachment's DTR
 * (Admin, Approver), and Time & Expense and Billing, who then approve only the detachments they're on.
 */
export const APPROVER_ROLES = Role.options.filter((r) => hasPermission(r, 'dtr.approve') || DTR_REVIEW_GRANT_ROLES.includes(r));
/** The roles whose users can be a detachment's DTR uploaders (the others upload every detachment's, or none). */
export const UPLOADER_ROLES = [...DTR_UPLOAD_GRANT_ROLES];

export type DetachmentData = z.output<typeof DetachmentInput>;
type Approvers = { primaryApproverId: number | null; secondaryApproverIds: number[]; dtrUploaderIds?: number[] };

/**
 * A detachment's approvers must be active users who can approve DTR, and its DTR uploaders active
 * Approver or Billing users. Nobody is both, so another approver decides what an uploader sends.
 * Users already set stay valid on edit.
 */
async function checkApprovers(db: Db, input: Approvers, before?: Approvers & { dtrUploaderIds: number[] }) {
  const check = async (id: number | null, path: string, roles: readonly Role[], message: string) => {
    if (!id) return;
    const user = await repo.userRole(db, id);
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
    const names = (await repo.userNames(db, both)).join(', ');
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

/** Adds a detachment to a client. */
export async function createDetachment(tx: Db, actor: AuditActor, clientId: number, input: DetachmentData) {
  await checkApprovers(tx, input);
  const { secondaryApproverIds, dtrUploaderIds = [], ...fields } = input;
  const created = withApproverIds(
    await repo.createDetachment(tx, {
      ...fields,
      name: input.name.toUpperCase(),
      clientId,
      secondaryApprovers: { create: secondaryApproverIds.map((userId) => ({ userId })) },
      dtrUploaders: { create: dtrUploaderIds.map((userId) => ({ userId })) },
    }),
  );
  await audit(tx, actor, { action: 'detachment.create', entity: 'detachment', entityId: created.id, after: created });
  return created;
}

/** Saves a detachment's form. */
export async function updateDetachment(tx: Db, actor: AuditActor, id: number, input: DetachmentData) {
  const found = await repo.detachmentWithApprovers(tx, id);
  if (!found) throw notFound('Detachment');
  const before = withApproverIds(found);
  await checkApprovers(tx, input, before);
  const { secondaryApproverIds, dtrUploaderIds, ...fields } = input;
  const updated = withApproverIds(
    await repo.updateDetachment(tx, id, {
      ...fields,
      name: input.name.toUpperCase(),
      secondaryApprovers: { deleteMany: {}, create: secondaryApproverIds.map((userId) => ({ userId })) },
      ...(dtrUploaderIds ? { dtrUploaders: { deleteMany: {}, create: dtrUploaderIds.map((userId) => ({ userId })) } } : {}),
    }),
  );
  await audit(tx, actor, { action: 'detachment.update', entity: 'detachment', entityId: id, before, after: updated });
  return updated;
}
