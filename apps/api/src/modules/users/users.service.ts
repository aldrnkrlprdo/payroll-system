import type { Prisma } from '@prisma/client';
import type { UserInput } from '@payroll/shared';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { assertUnused, badRequest, notFound } from '../../core/http/index.js';
import type { Db } from '../../infrastructure/database/prisma.js';
import type { PasswordHasher } from '../../infrastructure/security/password.js';
import type { UsersRepository } from './users.repository.js';

// Business rules for user accounts. Dependencies are injected (see createUsersService) so the
// rules can be unit-tested with fakes; routes get the real ones from the container.

export interface UserUpdateInput {
  fullName?: string;
  role?: UserInput['role'];
  isActive?: boolean;
  password?: string;
  employeeId?: number | null;
}

export interface Actor extends AuditActor {
  user: { id: number };
}

export interface UsersServiceDeps {
  repo: UsersRepository;
  hasher: PasswordHasher;
  transaction: <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>;
  db: Db;
}

const fieldError = (path: string, message: string) => badRequest(message, [{ path, message }]);

export function createUsersService({ repo, hasher, transaction, db }: UsersServiceDeps) {
  /** An employee can belong to one account only. */
  async function assertEmployeeLinkable(tx: Db, employeeId: number | null | undefined, userId?: number) {
    if (!employeeId) return;
    if (!(await repo.employeeExists(tx, employeeId))) throw fieldError('employeeId', 'No such employee');
    const other = await repo.findLinkedToEmployee(tx, employeeId, userId);
    if (other) throw fieldError('employeeId', `Already linked to ${other.username}`);
  }

  return {
    list: () => repo.list(db),

    async create(actor: Actor, input: UserInput) {
      return transaction(async (tx) => {
        await assertEmployeeLinkable(tx, input.employeeId);
        const created = await repo.create(tx, {
          username: input.username,
          fullName: input.fullName,
          role: input.role,
          employeeId: input.employeeId,
          passwordHash: await hasher.hash(input.password),
        });
        await audit(tx, actor, { action: 'user.create', entity: 'user', entityId: created.id, after: { ...created } });
        return created;
      });
    },

    async update(actor: Actor, id: number, input: UserUpdateInput) {
      if (id === actor.user.id && (input.isActive === false || (input.role && input.role !== 'ADMIN'))) {
        throw badRequest('You cannot deactivate or demote your own account');
      }
      return transaction(async (tx) => {
        const before = await repo.findPublic(tx, id);
        if (!before) throw notFound('User');
        await assertEmployeeLinkable(tx, input.employeeId, id);
        const updated = await repo.update(tx, id, {
          fullName: input.fullName,
          role: input.role,
          employeeId: input.employeeId,
          isActive: input.isActive,
          passwordHash: input.password ? await hasher.hash(input.password) : undefined,
        });
        // Changing role, status, password or employee signs the user out everywhere.
        const employeeChanged = input.employeeId !== undefined && input.employeeId !== before.employeeId;
        if (input.role || input.isActive === false || input.password || employeeChanged) await repo.deleteSessions(tx, id);
        await audit(tx, actor, {
          action: 'user.update',
          entity: 'user',
          entityId: id,
          before,
          after: { ...updated, passwordChanged: Boolean(input.password) },
        });
        return updated;
      });
    },

    /** Removes an account created by mistake. One with any activity is deactivated instead, so the audit log keeps its name. */
    async remove(actor: Actor, id: number) {
      if (id === actor.user.id) throw badRequest('You cannot delete your own account');
      return transaction(async (tx) => {
        const found = await repo.findWithActivity(tx, id);
        if (!found) throw notFound('User');
        const { _count, ...user } = found;
        assertUnused(user.username, { 'sign-ins or changes on record': _count.auditLog }, 'Deactivate it instead.');
        await repo.delete(tx, id);
        await audit(tx, actor, { action: 'user.delete', entity: 'user', entityId: id, before: user });
        return { id };
      });
    },
  };
}

export type UsersService = ReturnType<typeof createUsersService>;
