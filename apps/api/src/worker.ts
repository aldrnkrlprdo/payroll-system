import { prisma } from './infrastructure/database/prisma.js';
import { logger } from './infrastructure/logging/logger.js';
import { getBoss } from './infrastructure/queue/jobs.js';
import { jobHandlers } from './jobs/index.js';

// Background worker. The API only enqueues jobs; every handler is registered in src/jobs.
const boss = await getBoss();

for (const job of jobHandlers) {
  await boss.createQueue(job.queue);
  if (job.schedule) await boss.schedule(job.queue, job.schedule);
  await boss.work<never>(job.queue, async (batch) => {
    for (const item of batch) {
      const result = await job.handle(item.data);
      logger.info({ queue: job.queue, jobId: item.id, ...(result ?? {}) }, 'job done');
    }
  });
}

logger.info({ queues: jobHandlers.map((j) => j.queue) }, 'worker started');

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  logger.info({ signal }, 'worker shutting down');
  await boss.stop();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
