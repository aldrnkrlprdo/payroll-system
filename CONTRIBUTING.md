# Contributing

1. Fork the repository and create a branch from `main`.
2. Set up locally as described in the [README](README.md#quick-start).
3. Make your change, following [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md):
   - routes stay thin; business rules go in a service, queries in a repository;
   - money and hours use `decimal.js` through `@payroll/payroll-engine`, never floats;
   - a schema change is a new Prisma migration (`npm run db:migrate`); never edit an applied one;
   - government rate changes are data (effective-dated rows), not code.
4. Add or update tests next to the code (`*.test.ts`).
5. Run `npm run typecheck && npm test && npm run build`. CI runs the same checks, applies every migration to a fresh database and builds the Docker images.
6. Open a pull request that describes what changed and why.

Please report security issues privately, as described in [SECURITY.md](SECURITY.md).
