# Security

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's **private vulnerability reporting** (the Security tab → "Report a vulnerability"). Include steps to reproduce and the impact. You will get an acknowledgement within a few days.

## Security model

### Authentication and sessions
- Passwords are hashed with Argon2id. Login responses and timing are the same for unknown users, wrong passwords and inactive accounts.
- Sessions are server-side. The browser holds a random 256-bit token in an `httpOnly` cookie. In production the cookie is `Secure`, `SameSite=Strict` and `__Host-`-prefixed. The database stores only the token's SHA-256 hash.
- Sessions expire after `SESSION_IDLE_MINUTES` of inactivity and after 12 hours at most. Signing in replaces the browser's previous session. Changing a user's role, status, password or linked employee signs that user out everywhere.
- Login is limited to 5 attempts per minute per IP, and every failure is audited. All other routes share a limit of 300 requests per minute per IP.

### Authorization
- Every route declares the permission it needs (`requirePermission`). The role-to-permission map lives in `packages/shared/src/roles.ts`.
- DTR access is further limited to the posts a user is assigned to (`modules/dtr/dtr.scope.ts`).
- The web app hides what a role cannot use, but the API is the boundary.

### Cross-site requests
- `SameSite=Strict` session cookie.
- Fetch Metadata isolation: any request another site makes a browser send (`Sec-Fetch-Site: cross-site`) is refused before the session is loaded, except plain link navigations. Responses carry `Vary: Sec-Fetch-*`.
- State-changing requests that name an origin other than `APP_URL` are refused.
- Logout sends `Clear-Site-Data: "cookies", "storage", "cache"`.

### Data protection
- Government IDs and bank account numbers are encrypted with AES-256-GCM (`FIELD_ENCRYPTION_KEY`) and masked in responses unless the role may see them.
- API responses are sent with `Cache-Control: no-store`.
- Every change is recorded in `audit_log` with user, IP, and before and after values.
- Cookies and authorization headers are redacted from logs.

### Input and files
- All input is validated with Zod schemas. JSON bodies are capped at 1 MB and uploads at 10 MB, one file per request.
- Uploads are checked by their content (magic bytes) as well as by the declared type. File names are stripped of paths and control characters. Files are stored under random keys; storage keys cannot escape the storage root.
- Downloads are sent with `X-Content-Type-Options: nosniff` and an encoded `Content-Disposition`.

### Transport and headers
- API: helmet with `default-src 'none'`, `frame-ancestors 'none'` and same-origin resource policy.
- Web (nginx): CSP with `script-src 'self'`, `object-src 'none'`, `base-uri 'none'` and `frame-ancestors 'none'`; a report-only Trusted Types trial (`require-trusted-types-for 'script'`) to enforce once a release shows no violations; COOP `same-origin-allow-popups`; CORP `same-origin`; `X-Frame-Options: DENY`; Referrer-Policy; Permissions-Policy.
- HSTS starts at `max-age=300`. Raise it to a year in `deploy/security-headers.conf` once HTTPS is confirmed everywhere.
- `X-Forwarded-For` is trusted only through `TRUST_PROXY` hops, so clients cannot spoof their IP to get around rate limits or falsify the audit log.

## Operating it safely

- Generate `FIELD_ENCRYPTION_KEY` with a CSPRNG and store a copy outside the server. Without it the encrypted fields cannot be recovered.
- Use a strong `POSTGRES_PASSWORD`, and never expose PostgreSQL to the internet.
- Serve over HTTPS only, set `NODE_ENV=production`, and set `APP_URL` to the exact public origin.
- Back up the database and file storage, and test a restore.

## Known issues

`npm audit` still reports advisories that need major-version upgrades:

| Package | Advisory | Exposure here |
|---|---|---|
| `exceljs` (via `unzipper`, `uuid`) | Zip Slip in `unzipper`; buffer check in `uuid` | Workbooks are read in memory and never extracted to disk, so the Zip Slip path is not reached. Replacing or upgrading exceljs is tracked. |
| `prisma` 6 (via `effect`, `deepmerge-ts`, `@prisma/config`) | ReDoS and stack exhaustion in CLI dependencies | Affects the CLI and config loader, not request handling. Upgrade to Prisma 7+. |
| `pg-boss` 10 (via `cron-parser`) | Unbounded cron expansion | Cron expressions are fixed in code. Upgrade to pg-boss 12. |
