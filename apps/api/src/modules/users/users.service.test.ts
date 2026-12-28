import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../../infrastructure/database/prisma.js';
import type { PublicUser, UsersRepository } from './users.repository.js';
import { createUsersService } from './users.service.js';

// The service is built with fakes: no database, no argon2. Only the business rules run.

const user = (over: Partial<PublicUser> = {}): PublicUser => ({
  id: 2,
  username: 'clerk',
  fullName: 'Clerk',
  role: 'VIEWER',
  isActive: true,
  lastLoginAt: null,
  createdAt: new Date(0),
  employeeId: null,
  employee: null,
  ...over,
});

function setup(repo: Partial<Record<keyof UsersRepository, unknown>> = {}) {
  const auditLog = { create: vi.fn() };
  const tx = { auditLog } as unknown as Db;
  const fakeRepo = {
    findPublic: vi.fn(async () => user()),
    update: vi.fn(async (_db, id: number) => user({ id })),
    create: vi.fn(async (_db, data) => user({ id: 9, username: data.username, role: data.role })),
    deleteSessions: vi.fn(),
    employeeExists: vi.fn(async () => true),
    findLinkedToEmployee: vi.fn(async () => null),
    findWithActivity: vi.fn(async () => ({ ...user(), _count: { auditLog: 0 } })),
    delete: vi.fn(),
    ...repo,
  } as unknown as UsersRepository;
  const service = createUsersService({
    db: tx,
    repo: fakeRepo,
    hasher: { hash: async (p) => `hashed:${p}`, verify: async () => true },
    transaction: async (work) => work(tx as never),
  });
  return { service, repo: fakeRepo, auditLog };
}

const admin = { user: { id: 1 }, ip: '127.0.0.1' };

describe('users service', () => {
  it('hashes the password and audits the new account without the hash', async () => {
    const { service, repo, auditLog } = setup();
    await service.create(admin, { username: 'new', fullName: 'New', role: 'VIEWER', password: 'long-enough-password', employeeId: null });
    expect(repo.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ passwordHash: 'hashed:long-enough-password' }));
    expect(JSON.stringify(auditLog.create.mock.calls)).not.toContain('hashed:');
  });

  it('refuses to let admins deactivate or demote themselves', async () => {
    const { service } = setup();
    await expect(service.update(admin, 1, { isActive: false })).rejects.toThrow('your own account');
    await expect(service.update(admin, 1, { role: 'VIEWER' })).rejects.toThrow('your own account');
  });

  it('signs the user out everywhere when the password changes', async () => {
    const { service, repo } = setup();
    await service.update(admin, 2, { password: 'another-long-password' });
    expect(repo.deleteSessions).toHaveBeenCalledWith(expect.anything(), 2);
  });

  it('keeps sessions for a name-only change', async () => {
    const { service, repo } = setup();
    await service.update(admin, 2, { fullName: 'Renamed' });
    expect(repo.deleteSessions).not.toHaveBeenCalled();
  });

  it('links an employee to one account only', async () => {
    const { service } = setup({ findLinkedToEmployee: vi.fn(async () => ({ username: 'other' })) });
    await expect(service.update(admin, 2, { employeeId: 5 })).rejects.toThrow('Already linked to other');
  });

  it('deactivates instead of deleting an account with activity', async () => {
    const { service, repo } = setup({ findWithActivity: vi.fn(async () => ({ ...user(), _count: { auditLog: 3 } })) });
    await expect(service.remove(admin, 2)).rejects.toThrow('Deactivate it instead');
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it('refuses to delete your own account', async () => {
    const { service } = setup();
    await expect(service.remove(admin, 1)).rejects.toThrow('your own account');
  });
});
