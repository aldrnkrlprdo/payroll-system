import { LoginInput } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { actorOf, createSession, destroySession, requireAuth } from '../../core/auth/index.js';
import { container } from '../../container.js';

export const authRoutes: FastifyPluginAsync = async (app) => {
  const { auth } = container;

  app.post(
    '/auth/login',
    // Per-IP brute-force limit; failed attempts are also audited.
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const user = await auth.authenticate(req, LoginInput.parse(req.body));
      await createSession(req, reply, user.id);
      req.user = user;
      return auth.recordLogin(req, user);
    },
  );

  app.post('/auth/logout', async (req, reply) => {
    await auth.recordLogout(req, req.user);
    await destroySession(req, reply);
    // Wipe anything the browser kept for this origin: cookies, storage and cached responses.
    reply.header('clear-site-data', '"cookies", "storage", "cache"');
    return { ok: true };
  });

  app.get('/auth/me', { preHandler: requireAuth }, async (req) => auth.profile(actorOf(req).user));
};
