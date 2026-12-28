import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../../infrastructure/database/prisma.js';
import type { PeriodsRepository } from './periods.repository.js';
import { createPeriodsService, type PeriodsServiceDeps } from './periods.service.js';

type Status = 'OPEN' | 'LOCKED' | 'FINALIZED';

function setup(status: Status, repo: Partial<Record<keyof PeriodsRepository, unknown>> = {}, deps: Partial<PeriodsServiceDeps> = {}) {
  const tx = { auditLog: { create: vi.fn() } } as unknown as Db;
  const fakeRepo = {
    checklistCounts: vi.fn(async () => ({ dtr: [], pendingImports: 0, expenses: [], pendingLeave: 0, run: null, statements: [], payslipsStored: 0 })),
    setStatus: vi.fn(),
    latestDraftRun: vi.fn(async () => ({ id: 7 })),
    finalizeRun: vi.fn(async () => ({ expensesPaid: 2 })),
    countIssuedStatements: vi.fn(async () => 0),
    discardDrafts: vi.fn(async () => ({ runs: 1, statements: 0 })),
    ...repo,
  } as unknown as PeriodsRepository;
  const service = createPeriodsService({
    db: tx,
    repo: fakeRepo,
    transaction: (async (work: (t: never) => unknown) => work(tx as never)) as PeriodsServiceDeps['transaction'],
    lockRow: async (_tx, id) => ({ id, code: '2026-10-A', status }),
    recalculateEntries: async () => ({ changed: 0 }),
    queuePayslips: async () => 'job-1',
    onQueueError: vi.fn(),
    ...deps,
  });
  return { service, repo: fakeRepo };
}

const actor = { user: { id: 1 } };

describe('periods service', () => {
  it('locks an open period with nothing pending', async () => {
    const { service, repo } = setup('OPEN');
    await expect(service.lock(actor, 1)).resolves.toEqual({ status: 'LOCKED', recalculated: 0 });
    expect(repo.setStatus).toHaveBeenCalledWith(expect.anything(), 1, 'LOCKED', 1);
  });

  it('refuses to lock while DTR is pending review', async () => {
    const { service, repo } = setup('OPEN', {
      checklistCounts: vi.fn(async () => ({ dtr: [{ employeeId: 3, status: 'PENDING' }], pendingImports: 0, expenses: [], pendingLeave: 0, run: null, statements: [], payslipsStored: 0 })),
    });
    await expect(service.lock(actor, 1)).rejects.toThrow('1 employees have DTR entries pending review');
    expect(repo.setStatus).not.toHaveBeenCalled();
  });

  it('refuses to reopen while statements are issued', async () => {
    const { service } = setup('LOCKED', { countIssuedStatements: vi.fn(async () => 2) });
    await expect(service.reopen(actor, 1)).rejects.toThrow('Void them before reopening');
  });

  it('finalizes and reports that payslips were queued', async () => {
    const { service } = setup('LOCKED');
    await expect(service.finalize(actor, 1)).resolves.toEqual({ status: 'FINALIZED', runId: 7, payslipsQueued: true });
  });

  it('still finalizes when the queue is down, and says payslips were not queued', async () => {
    const onQueueError = vi.fn();
    const { service } = setup('LOCKED', {}, { queuePayslips: async () => Promise.reject(new Error('queue down')), onQueueError });
    await expect(service.finalize(actor, 1)).resolves.toEqual({ status: 'FINALIZED', runId: 7, payslipsQueued: false });
    expect(onQueueError).toHaveBeenCalled();
  });

  it('refuses to finalize without a computed payroll', async () => {
    const { service } = setup('LOCKED', { latestDraftRun: vi.fn(async () => null) });
    await expect(service.finalize(actor, 1)).rejects.toThrow('Compute the payroll of 2026-10-A before finalizing it');
  });
});
