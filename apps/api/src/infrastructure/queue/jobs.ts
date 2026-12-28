import PgBoss from 'pg-boss';
import { logger } from '../logging/logger.js';
import { config } from '../../config/env.js';

// Background jobs run by the worker (src/worker.ts, handlers in src/jobs). The API only enqueues them.

export const QUEUES = {
  /** Generates and stores every payslip PDF of a payroll run. Data: { runId }. */
  payslips: 'payslips.generate',
} as const;

let boss: Promise<PgBoss> | null = null;

/** A started pg-boss instance with the queues created (shared by the API and the worker). */
export function getBoss(): Promise<PgBoss> {
  boss ??= (async () => {
    const b = new PgBoss(config.DATABASE_URL);
    b.on('error', (err) => logger.error({ err }, 'pg-boss error'));
    await b.start();
    for (const name of Object.values(QUEUES)) await b.createQueue(name);
    return b;
  })();
  return boss;
}

export async function enqueue(queue: (typeof QUEUES)[keyof typeof QUEUES], data: object): Promise<string | null> {
  return (await getBoss()).send(queue, data);
}
