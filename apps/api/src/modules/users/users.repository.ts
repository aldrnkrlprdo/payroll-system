import type { Prisma, Role } from '@prisma/client';
import type { Db } from '../../infrastructure/database/prisma.js';

// Data access for user accounts. No business rules here: only queries.

/** The fields an account may expose. The password hash never leaves this module. */
export const publicUser = {
  id: true,
  username: true,
  fullName: true,
  role: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
  employeeId: true,
  employee: { select: { employeeNo: true, lastName: true, firstName: true } },
} as const satisfies Prisma.UserSelect;

export type PublicUser = Prisma.UserGetPayload<{ select: typeof publicUser }>;

export interface NewUser {
  username: string;
  fullName: string;
  role: Role;
  employeeId?: number | null;
  passwordHash: string;
}

export type UserChanges = Partial<Omit<NewUser, 'username'> & { isActive: boolean }>;

export type UserWithHash = Prisma.UserGetPayload<object>;
export type UserWithActivity = PublicUser & { _count: { auditLog: number } };

/** The data access the user and auth services depend on (a port; Prisma is one implementation). */
export interface UsersRepository {
  list(db: Db): Promise<PublicUser[]>;
  findPublic(db: Db, id: number): Promise<PublicUser | null>;
  findByUsername(db: Db, username: string): Promise<UserWithHash | null>;
  findWithActivity(db: Db, id: number): Promise<UserWithActivity | null>;
  findLinkedToEmployee(db: Db, employeeId: number, exceptUserId?: number): Promise<{ username: string } | null>;
  employeeExists(db: Db, employeeId: number): Promise<boolean>;
  create(db: Db, data: NewUser): Promise<PublicUser>;
  update(db: Db, id: number, data: UserChanges): Promise<PublicUser>;
  touchLastLogin(db: Db, id: number): Promise<unknown>;
  delete(db: Db, id: number): Promise<unknown>;
  deleteSessions(db: Db, userId: number): Promise<unknown>;
}

export const usersRepository: UsersRepository = {
  list: (db: Db) => db.user.findMany({ select: publicUser, orderBy: { username: 'asc' } }),

  findPublic: (db: Db, id: number) => db.user.findUnique({ where: { id }, select: publicUser }),

  findByUsername: (db: Db, username: string) => db.user.findUnique({ where: { username } }),

  findWithActivity: (db: Db, id: number) =>
    db.user.findUnique({ where: { id }, select: { ...publicUser, _count: { select: { auditLog: true } } } }),

  /** The username of another account already linked to the employee, if any. */
  findLinkedToEmployee: (db: Db, employeeId: number, exceptUserId?: number) =>
    db.user.findFirst({ where: { employeeId, id: { not: exceptUserId } }, select: { username: true } }),

  employeeExists: async (db: Db, employeeId: number) => (await db.employee.count({ where: { id: employeeId } })) > 0,

  create: (db: Db, data: NewUser) => db.user.create({ data, select: publicUser }),

  update: (db: Db, id: number, data: UserChanges) => db.user.update({ where: { id }, data, select: publicUser }),

  touchLastLogin: (db: Db, id: number) => db.user.update({ where: { id }, data: { lastLoginAt: new Date() } }),

  delete: (db: Db, id: number) => db.user.delete({ where: { id } }),

  deleteSessions: (db: Db, userId: number) => db.session.deleteMany({ where: { userId } }),
};

