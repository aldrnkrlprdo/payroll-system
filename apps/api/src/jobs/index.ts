import { purgeExpiredSessions } from '../core/auth/index.js';
import { QUEUES } from '../infrastructure/queue/jobs.js';
import { generateRunPayslips } from '../modules/payslips/payslips.service.js';

/** A background job: the queue it listens on, an optional cron schedule, and what it does. */
export interface JobHandler<T = unknown> {
  queue: string;
  /** Cron expression for recurring jobs; omit for jobs the API enqueues. */
  schedule?: string;
  handle(data: T): Promise<Record<string, unknown> | void>;
}

const payslips: JobHandler<{ runId: number }> = {
  queue: QUEUES.payslips,
  async handle({ runId }) {
    return { runId, stored: await generateRunPayslips(runId) };
  },
};

const sessionPurge: JobHandler = {
  queue: 'sessions.purge',
  schedule: '0 * * * *',
  handle: () => purgeExpiredSessions(),
};

/** Job registry: the worker runs every handler listed here. */
export const jobHandlers: JobHandler<never>[] = [payslips, sessionPurge];
