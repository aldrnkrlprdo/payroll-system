import { z } from 'zod';

// Runtime configuration, validated once at startup. A bad or missing value stops the process
// with a list of the offending variable names (never their values, which may be secrets).

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().default(3100),
  /** Public URL of the web app. Unsafe requests must come from this origin (CSRF defence). */
  APP_URL: z.url().default('http://localhost:5180'),
  /**
   * How many reverse proxies sit in front of the API. Client IPs (for rate limits and the audit
   * log) are read from X-Forwarded-For only through that many hops; 0 trusts no proxy header.
   */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  /** Requests one client may make per minute; routes such as login set a much lower limit of their own. */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(300),
  DATABASE_URL: z.string().min(1),
  SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(30),
  FIELD_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'FIELD_ENCRYPTION_KEY must be 32 bytes, base64-encoded'),
  STORAGE_DRIVER: z.enum(['local']).default('local'),
  LOCAL_STORAGE_DIR: z.string().default('./storage'),
});

export type Config = z.infer<typeof Env>;

function load(): Config {
  const parsed = Env.safeParse(process.env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return parsed.data;
}

export const config: Config = load();
