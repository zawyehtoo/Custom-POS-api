# retailpos-api

NestJS + Prisma API for RetailPOS, plus the shared package `@zawyehtoo/shared`
(Zod schemas, permissions, error codes) used by `retailpos-web`.

Specs live in `docs/`: start with `PRD.md`, then `TECHNICAL-PLAN.md` and `TECHNICAL-PLAN-PART-2.md`.

## Local development

Requires Node 22+ and Docker.

```bash
cp .env.example .env
docker compose -f docker-compose.dev.yml up -d   # PostgreSQL on :5433, MinIO (images) on :9100, console :9101
npm install
npm run build                                    # shared package, Prisma client, API
npx prisma migrate deploy
npm run db:seed                                  # roles and permissions
npm run dev                                      # API on http://localhost:4101/api/v1
```

## Tests

```bash
npm test    # integration tests against the retailpos_test database (created if missing)
```

Every endpoint that takes an id needs a row in `test/cross-tenant.test.ts`; a coverage test fails otherwise.

## Code layout

Each feature lives in `src/modules/<feature>/`:

| File | Holds |
| --- | --- |
| `<feature>.module.ts` | The Nest module: its controllers and providers, and what other modules may use. |
| `<feature>.controller.ts` | Routes only: permission decorator, `ZodPipe` validation, one call into the service. |
| `<feature>.service.ts` | Business rules, store-level permission checks, transactions and audit entries. No Prisma calls. |
| `<feature>.repository.ts` | Every database query, including raw SQL. Extends `TenantRepository` (`src/common/repository.ts`), so `organizationId` is added automatically. |
| `<feature>.dto.ts` | Request schemas and types (the schemas themselves live in `@zawyehtoo/shared`, so the web uses the same rules), Prisma include shapes, and the row → response mappers. |

Repository writes take the transaction client (`tx`) as their first argument, so a service can put several
repositories' writes and the audit entry in one transaction:

```ts
await this.stores.transaction(async (tx) => {
  const store = await this.stores.create(tx, data);
  await this.audit.record(tx, { action: 'store.created', /* … */ });
});
```

`src/common/core.module.ts` is global and provides the Prisma clients, `AuditService` and the access/role
lookups to every module. Raw SQL bypasses the tenant extension, so it always passes `organizationId` explicitly.

## Migrations

Prisma can't express a few constraints (partial unique indexes, composite foreign keys on optional
relations, trigram indexes), so they are hand-written at the end of the init migration. Every new
migration Prisma generates will try to drop them:

1. `npx prisma migrate dev --create-only --name <change>`
2. Delete any `DROP` statements for those constraints from the new `migration.sql`
3. `npx prisma migrate deploy`

`scripts/check-migrations.sh` (run in CI) fails if a migration still drops one. Never use `prisma db push`.

## Shared package

`packages/shared` is published to GitHub Packages by `.github/workflows/publish-shared.yml`
when a `shared-v*` tag is pushed. Bump its version first.
