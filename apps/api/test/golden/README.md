# Golden-master tests

These tests call the real API against the sample data and compare every response with a recorded snapshot in `__snapshots__/`. They pin behaviour so code can be restructured safely: a refactor must leave every snapshot unchanged.

## Running

Start with a **fresh, throwaway** database that has the migrations, seed and sample data applied. The write scenarios change it, so use a new one for every run.

Create it with the `C` collation, as CI does. The snapshots list rows in name order, and other locales (such as `en_US.utf8`) sort names differently. For example: `CREATE DATABASE golden TEMPLATE template0 LOCALE 'C' ENCODING 'UTF8';`.

```sh
export DATABASE_URL=postgresql://payroll:payroll@localhost:5433/golden?schema=public
export FIELD_ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
export SEED_ADMIN_PASSWORD=golden-master-admin-pw
(cd apps/api && npx prisma migrate deploy && npx tsx prisma/seed.ts && npx tsx prisma/test-data.ts)

GOLDEN_DATABASE_URL=$DATABASE_URL npm run test:golden
```

The database must use UTF-8 encoding. On Windows, create it with `ENCODING 'UTF8' TEMPLATE template0`.

## Changing behaviour on purpose

When a change is meant to alter a response, re-record on a fresh database with `npm run test:golden -- -u`, then review the snapshot diff in the pull request as part of the change.

Timestamps and UUIDs are normalised, spreadsheets are compared by cell values, and PDFs only by status and type. "Today" is fixed at 2026-12-01.
