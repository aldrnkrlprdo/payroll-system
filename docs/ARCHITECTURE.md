# Architecture

A modular monolith in an npm-workspaces monorepo. It runs as one Fastify API process, one pg-boss worker process and one React SPA. Pure TypeScript packages hold the rules that the browser and server share.

```
browser ──► nginx ──► Fastify API ──► PostgreSQL ◄── pg-boss worker
             (SPA)      │                               │
                        └──── file storage ◄────────────┘
```

## Packages

| Package | Depends on | Holds |
|---|---|---|
| `packages/payroll-engine` | decimal.js only | Pay, tax, contribution and hours arithmetic. No I/O. |
| `packages/shared` | zod | Input schemas, roles and permissions, and domain rules the web and API both apply. |
| `apps/api` | both packages | HTTP API, background worker, database access. |
| `apps/web` | `shared` | The SPA. It hides what a role cannot use, but the API is the security boundary. |

Import a package from its root (`@payroll/shared`), never from a deep path.

## API layers

```
src/
  config/          validated environment (fails fast and names the bad variables)
  core/            cross-cutting concerns, independent of any feature
    auth/          sessions, route guards, actorOf()
    audit/         audit log writer and the safety-net hook
    http/          error types, error handler, param parsing
    security/      headers, rate limit, CSRF origin check
  infrastructure/  adapters to the outside world
    database/      Prisma client, Db type, inTransaction (unit of work)
    queue/         pg-boss
    storage/       FileStorage interface and implementations
    security/      field encryption, password hashing, upload verification
    logging/       pino logger
  modules/<name>/  one folder per feature
  shared/          domain helpers used by several modules
  jobs/            background job handlers (job registry)
  container.ts     composition root
  app.ts           HTTP pipeline; server.ts / worker.ts are the entry points
```

Dependencies point inward: `modules` may use `core`, `infrastructure` and `shared`; `core` and `infrastructure` never import a module. Only `container.ts` knows which concrete implementation backs each dependency.

### Inside a module

| File | Responsibility |
|---|---|
| `<name>.routes.ts` | HTTP only: guards, parse input with Zod, call the service, set the status code. |
| `<name>.service.ts` | Business rules, transactions and audit entries. Built by a factory that receives its dependencies. |
| `<name>.repository.ts` | Prisma queries, and nothing else. Each function takes a `Db` (the client or an open transaction), so the service decides the transaction boundary. |
| `<name>.lifecycle.ts`, `*.calc.ts`, `*.rules.ts` … | Pure rules (state machines, calculations), tested without a database. |
| `<name>.serialize.ts`, `*.report.ts`, `*.sheets.ts` | Pure shaping: rows to API responses, figures to workbooks. |
| `<name>.domain.ts`, `*.statements.ts`, `*.validation.ts` … | Domain operations that several services share. They take an open transaction (`tx`) and never start one themselves. |

Every module follows this shape. No route file imports Prisma; the only exception is the health check's database ping. `users`, `auth` and `periods` are the smallest examples to read first. Larger modules split their service by use case: `dtr.imports.service.ts` handles uploads and `dtr.entries.service.ts` handles review and the timesheet; `employees.import.ts` and `clients.import.ts` handle the spreadsheet imports.

Services take a signed-in request as their `actor` (`actorOf(req)`) for audit entries and ownership checks. They never read `req` or `reply` beyond that. File downloads come back from the service as `{ filename, data }` or a workbook, and the route sets the headers.

## Design patterns in use

| Pattern | Where | Why |
|---|---|---|
| Composition root and dependency injection | `container.ts`, `create*Service(deps)` | Services get their collaborators passed in, so tests swap in fakes (`users.service.test.ts`, `periods.service.test.ts`). |
| Repository | `*.repository.ts` | Keeps queries in one place and the business rules free of persistence details. |
| Unit of work | `inTransaction()` and repositories that accept a `Db` | Several repository calls commit or roll back together. |
| State machine | `periods.lifecycle.ts` | One transition table decides every period status change. |
| Strategy and factory | `FileStorage`, `createStorage()`; `PasswordHasher` | Swap storage backends or hashing without touching callers. |
| Registry | `modules/index.ts`, `jobs/index.ts` | Adding a feature or a job is one line; `app.ts` and `worker.ts` stay unchanged. |
| Command (job handlers) | `jobs/index.ts` | Each background job is an object with a queue, an optional schedule and `handle()`. |
| Facade (barrels) | `core/http/index.ts`, `core/auth/index.ts` | One import path per concern. |
| Effective dating | `shared/effective-dating.ts`, government tables | Rates change by adding rows, never by editing code. |
| Snapshot | payroll and billing lines | Finalized results keep the rates they used. |

## Request pipeline

1. `onRequest`: CSRF origin check, global rate limit, session lookup. The cookie token is hashed and compared with `sessions.id`.
2. Route `preHandler`: permission guard (`requirePermission`, `requireAnyPermission`).
3. Handler: Zod parse, then service, then repository.
4. Errors: services throw `HttpError` (`badRequest`, `conflict`, `notFound`, …). `ZodError` becomes 400 with field details. Prisma's unique-constraint error becomes 409. Anything else is logged and returned as a generic 500.
5. `onSend`: `Cache-Control: no-store`. `onResponse`: if a change recorded no audit entry, the safety-net hook records one.

## Concurrency

Each write that depends on a period's status locks that period's row inside its own transaction (`lockPeriodRow`, with `FOR SHARE` for writes and `FOR UPDATE` for status changes). A status change therefore waits for every in-flight write that checked the old status, and vice versa.

## Background jobs

The API only enqueues jobs. `worker.ts` reads `jobs/index.ts` and, for each handler, creates its queue, schedules it if needed and starts it. Jobs must be safe to run twice; payslip generation upserts by line.

## Testing

- Pure rules: colocated `*.test.ts` files in both packages and in the API modules.
- Services: built with fake repositories, a fake hasher and a pass-through transaction.
- HTTP: `app.test.ts` builds the real app with no database and checks headers, guards, CSRF and error shapes.
- Migrations: CI applies every migration to a fresh PostgreSQL and checks that the result matches `schema.prisma`.
- Golden master: `test/golden/` runs scenarios against the real app and a seeded PostgreSQL, and compares every response with the recorded snapshots (`npm run test:golden`; CI runs it as the `golden` job). These scenarios cover each module's reads, writes, error cases and downloads. A refactor must leave the snapshots unchanged. Record them again (`npm run test:golden -- -u`) only for an intended change in behavior, and review the snapshot diff.
