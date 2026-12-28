import { hasPermission, type Permission } from '@payroll/shared';
import type { preHandlerAsyncHookHandler } from 'fastify';
import { forbidden, unauthorized } from '../http/errors.js';

// Route guards. The API is the security boundary: the web app only hides what a role cannot use.

export const requireAuth: preHandlerAsyncHookHandler = async (req) => {
  if (!req.user) throw unauthorized();
};

export function requirePermission(permission: Permission): preHandlerAsyncHookHandler {
  return async (req) => {
    if (!req.user) throw unauthorized();
    if (!hasPermission(req.user.role, permission)) throw forbidden();
  };
}

/** Allows users holding any of the permissions (e.g. DTR pages for both uploaders and approvers). */
export function requireAnyPermission(...permissions: Permission[]): preHandlerAsyncHookHandler {
  return async (req) => {
    if (!req.user) throw unauthorized();
    if (!permissions.some((p) => hasPermission(req.user!.role, p))) throw forbidden();
  };
}
