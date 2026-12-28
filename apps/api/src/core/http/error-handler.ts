import { Prisma } from '@prisma/client';
import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { HttpError } from './errors.js';

/** Maps known errors to consistent JSON responses: { message, details? }. */
export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ message: err.message, details: err.details });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        message: 'Please check the highlighted fields',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') {
        const target = (err.meta?.target as string[] | undefined)?.join(', ');
        return reply.status(409).send({ message: `A record with the same ${target ?? 'value'} already exists` });
      }
      if (err.code === 'P2025') return reply.status(404).send({ message: 'Record not found' });
    }
    const status = (err as FastifyError).statusCode;
    if (status && status < 500) return reply.status(status).send({ message: err.message });

    req.log.error(err);
    return reply.status(500).send({ message: 'Something went wrong. Please try again.' });
  });
}
