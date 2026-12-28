import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../../infrastructure/database/prisma.js';
import { healthRepository } from './health.repository.js';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  // Liveness and database readiness for the load balancer or uptime monitor. No details leak out.
  app.get('/health', { config: { rateLimit: false } }, async (_req, reply) => {
    try {
      await healthRepository.ping(prisma);
      return { status: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'unavailable' });
    }
  });
};
