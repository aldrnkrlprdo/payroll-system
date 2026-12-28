import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../http/errors.js';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface SecurityOptions {
  /** The web app's URL. Unsafe requests from any other origin are refused. */
  appUrl: string;
}

/**
 * Refuses state-changing requests that a browser sent from another site (CSRF). The session cookie
 * is already SameSite=Strict; this is the second layer, as OWASP recommends. Requests without
 * Origin or Sec-Fetch-Site headers are not from a browser page, so they carry no ambient cookie risk.
 */
export function isCrossSiteRequest(req: Pick<FastifyRequest, 'method' | 'headers'>, appOrigin: string): boolean {
  if (!UNSAFE_METHODS.has(req.method)) return false;
  const origin = req.headers.origin;
  if (origin) return origin !== appOrigin;
  return req.headers['sec-fetch-site'] === 'cross-site';
}

/** Security headers, a global rate limit, CSRF origin checks and no caching of API responses. */
export async function registerSecurity(app: FastifyInstance, { appUrl }: SecurityOptions) {
  const appOrigin = new URL(appUrl).origin;

  // The API returns JSON and file downloads, never pages: lock everything down.
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });

  // Generous for normal use; routes such as login set a much lower limit of their own.
  await app.register(rateLimit, { global: true, max: 300, timeWindow: '1 minute' });

  app.addHook('onRequest', async (req) => {
    if (isCrossSiteRequest(req, appOrigin)) throw new HttpError(403, 'Cross-site request refused');
  });

  // Payroll data must not linger in browser or proxy caches.
  app.addHook('onSend', async (_req, reply, payload) => {
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    return payload;
  });
}
