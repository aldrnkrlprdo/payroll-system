import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../../infrastructure/database/prisma.js';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  // Liveness and database readiness for the load balancer or uptime monitor. No details leak out.
  app.get('/health', { config: { rateLimit: false } }, async (_req, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { status: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'unavailable' });
    }
  });
};
