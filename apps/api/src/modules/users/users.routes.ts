import { PASSWORD_MIN_LENGTH, Role, UserInput } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf, requirePermission } from '../../core/auth/index.js';
import { idParam } from '../../core/http/index.js';
import { container } from '../../container.js';

// HTTP layer only: validate input, call the service, shape the response.

const UserUpdate = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  role: Role.optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(PASSWORD_MIN_LENGTH).max(200).optional(),
  employeeId: z.number().int().positive().nullable().optional(),
});

export const userRoutes: FastifyPluginAsync = async (app) => {
  const { users } = container;
  app.addHook('preHandler', requirePermission('users.manage'));

  app.get('/users', async () => users.list());

  app.post('/users', async (req, reply) => {
    const user = await users.create(actorOf(req), UserInput.parse(req.body));
    return reply.status(201).send(user);
  });

  app.patch('/users/:id', async (req) => users.update(actorOf(req), idParam(req.params), UserUpdate.parse(req.body)));

  app.delete('/users/:id', async (req) => users.remove(actorOf(req), idParam(req.params)));
};
