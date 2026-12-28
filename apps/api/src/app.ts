import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import { config } from './config/env.js';
import { registerAuditHook } from './core/audit/audit.js';
import { registerSessionHook } from './core/auth/index.js';
import { registerErrorHandler } from './core/http/index.js';
import { registerSecurity } from './core/security/security.js';
import { modules } from './modules/index.js';

/** Builds the HTTP application: cross-cutting plugins first, then every feature module under /api. */
export async function buildApp() {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      // Session tokens must never reach the logs.
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    },
    // Trust X-Forwarded-For through TRUST_PROXY hops only, so clients cannot spoof their IP.
    trustProxy: (_address: string, hop: number) => hop < config.TRUST_PROXY,
    bodyLimit: 1024 * 1024, // JSON bodies; spreadsheet uploads go through multipart below
  });

  registerErrorHandler(app);
  await registerSecurity(app, { appUrl: config.APP_URL, rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE });
  await app.register(cookie);
  // One spreadsheet or attachment per upload; 10 MB is far above a cut-off's DTR.
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
  registerSessionHook(app);
  registerAuditHook(app);

  await app.register(
    async (api) => {
      for (const module of modules) for (const routes of module.routes) await api.register(routes);
    },
    { prefix: '/api' },
  );

  return app;
}
