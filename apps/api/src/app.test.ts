import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Builds the real application with no reachable database, to check the HTTP pipeline:
// security headers, CSRF origin checks, authentication guards and error shapes.

const APP_URL = 'https://payroll.example.com';
let app: FastifyInstance;

beforeAll(async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    APP_URL,
    DATABASE_URL: 'postgresql://nobody:nothing@127.0.0.1:1/none?connect_timeout=1',
    FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  });
  const { buildApp } = await import('./app.js');
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app?.close();
});

describe('HTTP pipeline', () => {
  it('sends security headers and forbids caching', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/users' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('requires a session for protected routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/users' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ message: 'Please sign in' });
  });

  it('refuses state-changing requests from another site', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: 'https://evil.example' },
      payload: { username: 'admin', password: 'x' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('refuses cross-site reads before checking the session', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/users', headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' } });
    expect(res.statusCode).toBe(403);
    expect(res.headers.vary).toContain('Sec-Fetch-Site');
  });

  it('clears site data on logout', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { origin: APP_URL } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['clear-site-data']).toBe('"cookies", "storage", "cache"');
  });

  it('rejects invalid input with field details before touching the database', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: APP_URL }, payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json().details).toBeInstanceOf(Array);
  });

  it('reports the database as unavailable without leaking details', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'unavailable' });
  });

  it('answers unknown routes with 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(res.statusCode).toBe(404);
  });
});
