import type { SessionUser } from '@payroll/shared';
import type { FastifyRequest } from 'fastify';
import { unauthorized } from '../http/errors.js';

/** A request whose user is signed in: what services receive as the actor of a change. */
export type AuthenticatedRequest = FastifyRequest & { user: SessionUser };

/** The signed-in request, for passing to services as the actor. Throws 401 when no one is signed in. */
export function actorOf(req: FastifyRequest): AuthenticatedRequest {
  if (!req.user) throw unauthorized();
  return req as AuthenticatedRequest;
}
