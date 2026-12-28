import { randomBytes } from 'node:crypto';
import type { SessionUser } from '@payroll/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../../config/env.js';
import { prisma } from '../../infrastructure/database/prisma.js';
import { sha256 } from '../../infrastructure/security/crypto.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
    sessionId: string | null;
  }
}

// Server-side sessions: the browser holds a random token in an httpOnly cookie and the database
// stores only its SHA-256 hash, so a leaked database cannot be replayed as a login.

const isProduction = config.NODE_ENV === 'production';

/** The __Host- prefix makes browsers refuse the cookie unless it is Secure, host-only and on path "/". */
export const SESSION_COOKIE = isProduction ? '__Host-session' : 'session';
const ABSOLUTE_LIFETIME_MS = 12 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 60 * 1000;
const idleMs = () => config.SESSION_IDLE_MINUTES * 60 * 1000;

const cookieOptions = {
  path: '/',
  httpOnly: true,
  secure: isProduction,
  sameSite: 'strict' as const,
};

export async function createSession(req: FastifyRequest, reply: FastifyReply, userId: number) {
  // Never reuse a session across a login: drop the one the browser came with.
  if (req.sessionId) await prisma.session.deleteMany({ where: { id: req.sessionId } });
  const token = randomBytes(32).toString('base64url');
  await prisma.session.create({
    data: {
      id: sha256(token),
      userId,
      expiresAt: new Date(Date.now() + ABSOLUTE_LIFETIME_MS),
      ip: req.ip,
      userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
    },
  });
  reply.setCookie(SESSION_COOKIE, token, cookieOptions);
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply) {
  if (req.sessionId) await prisma.session.deleteMany({ where: { id: req.sessionId } });
  reply.clearCookie(SESSION_COOKIE, cookieOptions);
}

/** Loads the signed-in user from the session cookie on every request. */
export function registerSessionHook(app: FastifyInstance) {
  app.decorateRequest('user', null);
  app.decorateRequest('sessionId', null);

  app.addHook('onRequest', async (req) => {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const id = sha256(token);
    const session = await prisma.session.findUnique({ where: { id }, include: { user: true } });
    if (!session) return;

    const now = Date.now();
    const idle = now - session.lastSeenAt.getTime() > idleMs();
    if (idle || session.expiresAt.getTime() < now || !session.user.isActive) {
      await prisma.session.deleteMany({ where: { id } });
      return;
    }
    if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await prisma.session.update({ where: { id }, data: { lastSeenAt: new Date(now) } });
    }
    req.sessionId = id;
    req.user = {
      id: session.user.id,
      username: session.user.username,
      fullName: session.user.fullName,
      role: session.user.role,
      employeeId: session.user.employeeId,
    };
  });
}

/** Removes expired sessions. Run periodically by the worker. */
export async function purgeExpiredSessions() {
  const idleCutoff = new Date(Date.now() - idleMs());
  await prisma.session.deleteMany({ where: { OR: [{ expiresAt: { lt: new Date() } }, { lastSeenAt: { lt: idleCutoff } }] } });
}
