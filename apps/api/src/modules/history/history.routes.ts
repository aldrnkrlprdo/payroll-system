import { HistoryQuery } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { actorOf, requireAuth } from '../../core/auth/index.js';
import { container } from '../../container.js';

export const historyRoutes: FastifyPluginAsync = async (app) => {
  app.get('/history', { preHandler: requireAuth }, async (req) => container.history.page(actorOf(req).user.role, HistoryQuery.parse(req.query)));
};
