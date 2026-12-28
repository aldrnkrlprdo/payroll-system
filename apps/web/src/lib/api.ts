export interface FieldIssue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: FieldIssue[],
  ) {
    super(message);
  }
}

/**
 * Fetch wrapper for the Fastify API. The session cookie is sent automatically (same origin).
 * String bodies are JSON; a FormData body (file upload) sets its own content type.
 */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(typeof init?.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  const body = res.headers.get('content-type')?.includes('application/json') ? await res.json() : undefined;

  if (!res.ok) {
    const b = body as { message?: string; details?: FieldIssue[] } | undefined;
    throw new ApiError(res.status, b?.message ?? res.statusText, b?.details);
  }
  return body as T;
}

export const post = <T>(path: string, data?: unknown) =>
  api<T>(path, { method: 'POST', body: data === undefined ? undefined : JSON.stringify(data) });

export const put = <T>(path: string, data: unknown) => api<T>(path, { method: 'PUT', body: JSON.stringify(data) });

export const patch = <T>(path: string, data: unknown) => api<T>(path, { method: 'PATCH', body: JSON.stringify(data) });

export const del = <T>(path: string) => api<T>(path, { method: 'DELETE' });

/** Builds a query string, skipping empty values. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)]))}` : '';
}
