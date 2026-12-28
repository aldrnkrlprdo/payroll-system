import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../http/errors.js';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface SecurityOptions {
  /** The web app's URL. Unsafe requests from any other origin are refused. */
  appUrl: string;
  /** Requests one client may make per minute. */
  rateLimitPerMinute: number;
}

type RequestLike = Pick<FastifyRequest, 'method' | 'headers'>;

/**
 * Fetch Metadata resource isolation: a request another site triggered is refused, unless it is a
 * plain link navigation. Browsers send Sec-Fetch-Site on every request; clients without it
 * (curl, scripts) carry no ambient cookies, so they pass.
 */
function isCrossSiteFetch(req: RequestLike): boolean {
  if (req.headers['sec-fetch-site'] !== 'cross-site') return false;
  const navigation = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate';
  const embedded = ['object', 'embed'].includes(String(req.headers['sec-fetch-dest']));
  return !navigation || embedded;
}

/**
 * Refuses requests another site made a browser send (CSRF and cross-site reads). The session
 * cookie is already SameSite=Strict; these checks are the second layer. State-changing requests
 * must also come from the app's own origin when the browser names one.
 */
export function isCrossSiteRequest(req: RequestLike, appOrigin: string): boolean {
  if (isCrossSiteFetch(req)) return true;
  if (!UNSAFE_METHODS.has(req.method)) return false;
  const origin = req.headers.origin;
  return origin !== undefined && origin !== appOrigin;
}

/** Security headers, a global rate limit, CSRF origin checks and no caching of API responses. */
export async function registerSecurity(app: FastifyInstance, { appUrl, rateLimitPerMinute }: SecurityOptions) {
  const appOrigin = new URL(appUrl).origin;

  // The API returns JSON and file downloads, never pages: lock everything down.
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });

  // Generous for normal use; routes such as login set a much lower limit of their own.
  await app.register(rateLimit, { global: true, max: rateLimitPerMinute, timeWindow: '1 minute' });

  // Runs before the session is loaded, so a refusal reveals nothing about sessions or records.
  app.addHook('onRequest', async (req, reply) => {
    reply.header('vary', 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site');
    if (isCrossSiteRequest(req, appOrigin)) throw new HttpError(403, 'Cross-site request refused');
  });

  // Payroll data must not linger in browser or proxy caches.
  app.addHook('onSend', async (_req, reply, payload) => {
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    return payload;
  });
}
