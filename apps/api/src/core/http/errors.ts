// Application errors. Throw these from services; the error handler turns them into JSON responses.

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Record') => new HttpError(404, `${what} not found`);
export const badRequest = (message: string, details?: unknown) => new HttpError(400, message, details);
export const conflict = (message: string) => new HttpError(409, message);
export const forbidden = () => new HttpError(403, 'You do not have permission to do this');
export const unauthorized = () => new HttpError(401, 'Please sign in');

/**
 * Refuses to delete a record that other records still refer to, naming them, e.g.
 * "ACME has 3 detachments and billing statements, so it can't be deleted. Mark it inactive instead."
 */
export function assertUnused(what: string, uses: Record<string, number>, instead: string) {
  const found = Object.entries(uses)
    .filter(([, count]) => count > 0)
    .map(([name]) => name);
  if (!found.length) return;
  const list = found.length > 1 ? `${found.slice(0, -1).join(', ')} and ${found.at(-1)}` : found[0];
  throw conflict(`${what} has ${list}, so it can't be deleted. ${instead}`);
}
