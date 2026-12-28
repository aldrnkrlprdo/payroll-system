import type { FastifyPluginAsync } from 'fastify';
import { requireAuth } from '../../core/auth/index.js';
import { container } from '../../container.js';

export const referenceRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', requireAuth);
  app.get('/reference', async () => container.reference.lookups());
};
