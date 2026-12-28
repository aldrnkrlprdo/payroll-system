import { isOfficer, ROLE_PERMISSIONS, type LoginInput, type SessionUser } from '@payroll/shared';
import { audit, type AuditActor } from '../../core/audit/audit.js';
import { HttpError } from '../../core/http/index.js';
import type { Db } from '../../infrastructure/database/prisma.js';
import type { PasswordHasher } from '../../infrastructure/security/password.js';
import { dtrScopes } from '../dtr/dtr.scope.js';
import type { UsersRepository } from '../users/users.repository.js';
import type { getSettings } from '../../shared/settings.js';

export interface AuthServiceDeps {
  db: Db;
  users: UsersRepository;
  hasher: PasswordHasher;
  settings: typeof getSettings;
  /** A hash verified when the username doesn't exist, so response time doesn't reveal valid usernames. */
  dummyHash: Promise<string>;
}

const INVALID_LOGIN = 'Incorrect username or password';

export function createAuthService({ db, users, hasher, settings, dummyHash }: AuthServiceDeps) {
  return {
    /** Checks the credentials. Every failure gets the same message and costs the same time. */
    async authenticate(actor: AuditActor, input: LoginInput): Promise<SessionUser> {
      const user = await users.findByUsername(db, input.username.toLowerCase());
      const valid = await hasher.verify(user?.passwordHash ?? (await dummyHash), input.password);

      if (!user || !valid || !user.isActive) {
        await audit(db, actor, { action: 'login.failed', entity: 'user', entityId: user?.id, after: { username: input.username } });
        throw new HttpError(401, INVALID_LOGIN);
      }
      await users.touchLastLogin(db, user.id);
      return { id: user.id, username: user.username, fullName: user.fullName, role: user.role, employeeId: user.employeeId };
    },

    async recordLogin(actor: AuditActor, user: SessionUser) {
      await audit(db, actor, { action: 'login', entity: 'user', entityId: user.id });
      return { user, permissions: ROLE_PERMISSIONS[user.role] };
    },

    async recordLogout(actor: AuditActor, user: SessionUser | null) {
      if (user) await audit(db, actor, { action: 'logout', entity: 'user', entityId: user.id });
    },

    /** The signed-in user's profile: permissions, whether DTR Entry applies, and DTR scopes. */
    async profile(user: SessionUser) {
      // Officers (Settings → Payroll → Officers) have no DTR Entry.
      const employee = user.employeeId
        ? await db.employee.findUnique({ where: { id: user.employeeId }, select: { group: true, employeeNo: true, status: true } })
        : null;
      const noDtr = employee ? isOfficer(employee, (await settings(db)).payroll.officerEmployeeNos) : false;
      return { user, permissions: ROLE_PERMISSIONS[user.role], noDtr, dtr: await dtrScopes(user) };
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
