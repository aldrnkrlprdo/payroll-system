import { badRequest } from './errors.js';

/** Parses a numeric route param. */
export function idParam(params: unknown, name = 'id'): number {
  const raw = (params as Record<string, string>)[name];
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw badRequest(`Invalid ${name}`);
  return id;
}
