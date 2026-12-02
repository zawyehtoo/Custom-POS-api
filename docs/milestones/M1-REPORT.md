# Milestone 1 Report: Foundation

**Date:** 2026-12-02
**Scope:** Technical Plan Part 2 §10, M1
**Status:** Done locally, not committed or pushed. Web CI and the web Docker image wait on publishing `@zawyehtoo/shared` (see "Outstanding issues").

---

## 1. Implemented features

### API (`retailpos-api`)
- **Shared package `@zawyehtoo/shared`:** permission keys and the six-role matrix (PRD §4.3), error codes (Part 2 §7.2), Zod request schemas, response types, Myanmar phone normalization, and a Zawgyi detector.
- **Database:** full Prisma schema from Technical Plan Part 1, one init migration including the hand-written constraints (§3.3), and an idempotent seed for roles and permissions.
- **Tenant isolation (D10):**
  - Request context in AsyncLocalStorage.
  - A Prisma extension that adds `organizationId` to every query on tenant-owned models.
  - Composite foreign keys.
  - Lookups that return 404 before checking permissions, so ids from other organizations never confirm existence.
- **Auth:**
  - Signup creates the organization, owner, first store and its number sequence, and the nine payment methods.
  - Login accepts email, phone or username, with a timing-equalised unknown-user path.
  - Lockout after 5 failures for 15 minutes.
  - 15-minute access JWTs and rotating refresh tokens in an httpOnly cookie, with reuse detection and a 30-second grace period for parallel tabs.
  - Logout; password reset by email (SES, or the log in development); change password.
  - Forced change of admin-set temporary passwords (P9).
  - Rate limits on signup, login and reset.
- **Permissions:** a global guard checks each permission and services enforce store scope. Changes to roles, membership or passwords take effect on the next request.
- **Endpoints:**
  - `GET /me`
  - Organization, settings and payment methods (cash can't be disabled)
  - Stores (immutable code; archiving needs no open sessions)
  - Registers
  - Users (create, edit, roles, activate/deactivate, admin password reset)
  - `GET /roles`, `GET /audit-logs`, `GET /health`
- **Business rules:**
  - Role escalation is blocked (BR-029): only Owners grant or change Owners, and Store Managers can only create Cashiers or Inventory Staff in their own stores.
  - The last active Owner can't be removed.
  - Users can't deactivate themselves.
  - Duplicates are reported against the field the user typed.
  - Zawgyi names are rejected.
- **Audit log** entries are written in the same transaction for every change in this milestone, plus login, failed login, lockout and password events.

### Web (`retailpos-web`)
- **Sign-in screens:** sign in, create a business account, forgot password, reset password, and change password (forced or voluntary).
- **Admin shell:** navigation filtered by permission, user menu, and a mobile menu. The session is restored from the refresh cookie and refreshed transparently.
- **Home:** setup shortcuts, filtered by permission. The dashboard comes in M6.
- **Stores:** list, create dialog, and detail page with receipt text, archive/restore, and registers (add, rename, archive).
- **Employees:**
  - List with search, status and store filters.
  - Create form: username shown with the business-code prefix, phone, optional email, generated temporary password, and a role editor that disables roles the user can't grant.
  - A handover dialog showing the new employee's sign-in details.
  - Detail page: edit, roles, reset password, deactivate/reactivate.
- **Roles:** read-only permission matrix.
- **Settings:** business name, cash rounding, negative stock, and payment methods (including the label for "Other").
- **UI:** shared form, error, empty, loading and confirmation components, plus Noto Sans and Noto Sans Myanmar fonts.

### Infrastructure
- API Dockerfile (the image builds) and the web Dockerfile.
- Production `docker-compose.yml` and Caddyfile (one origin, TLS) for the T6 single-instance setup.
- Development Postgres compose file.
- GitHub Actions:
  - API CI: migration guard, typecheck, lint, tests on Postgres, build, `npm audit`, image push to GHCR.
  - Web CI.
  - `@zawyehtoo/shared` publish workflow.
- `scripts/check-migrations.sh`: fails CI if a new migration drops a hand-written constraint, which Prisma tries to do every time.
- `.claude/launch.json` for running both apps.

## 2. Files created

All files are new: both repos were created in this milestone.

| Area | Files |
|---|---|
| Shared package | `retailpos-api/packages/shared/src/{permissions,errors,enums,index}.ts`, `schemas/{common,auth,organization,users}.ts`, `zawgyi/{detector,model-data}.ts` + licence |
| API core | `retailpos-api/src/{app,main,config,load-env,seed}.ts`, `src/common/{access,audit.service,context,errors,pagination,passwords,prisma,zod.pipe}.ts` |
| API modules | `src/modules/{auth,organizations,stores,registers,users,audit}/*` |
| Database | `prisma/schema.prisma`, `prisma/migrations/20261202091229_init/migration.sql` |
| API tests | `test/{auth,users,stores,cross-tenant,shared}.test.ts`, `test/{helpers,env,global-setup}.ts` |
| Web | `retailpos-web/src/app/(auth)/*`, `src/app/(admin)/*`, `src/lib/{api,auth,forms,queries}.ts(x)`, `src/components/common.tsx`, shadcn/ui components |
| Ops | Both `Dockerfile`s, `deploy/*`, `docker-compose.dev.yml`, `.github/workflows/*`, both READMEs, `.claude/launch.json` |

## 3. Database changes

- Migration `20261202091229_init` creates every table in Technical Plan Part 1 §3.2. It also adds:
  - the partial unique indexes for one open session per register and per user, and one cash payment per sale
  - the composite tenant foreign keys on optional relations
  - `NULLS NOT DISTINCT` on role assignments
  - CHECK constraints
  - trigram search indexes
- The seed upserts 39 permissions and 6 roles.

## 4. API changes

Implemented as specified in Technical Plan Part 2 §7. The one addition is `GET /api/v1/health` for container health checks.

## 5. Tests executed

| Check | Result |
|---|---|
| API integration + unit tests (Jest, real PostgreSQL 16) | **58 passed**, 5 suites |
| Cross-tenant suite | Every route with an `:id` plus 3 body/query reference cases return 404 for another organization. A coverage test fails if a new `:id` route has no case |
| Migration guard | Passed |
| API typecheck (`tsc --noEmit`, strict) and ESLint | Clean |
| Web typecheck, ESLint, `next build` | Clean |
| `npm audit --omit=dev` | 0 vulnerabilities (web needed a PostCSS override, see below) |
| API Docker image build | Succeeded (663 MB) |
| Browser walkthrough (built-in browser, both dev servers) | Passed (below) |

**Browser walkthrough:**
1. Signed up as an owner.
2. Created a second store and a register.
3. Created a cashier with username, phone and no email.
4. Signed out and signed in as the cashier using the phone number, and was forced to the password change, including when opening `/stores` directly.
5. After changing the password, the cashier saw only Home and Stores, and only their own store.
6. Deactivated the cashier through the API while they were signed in. Their next click returned them to the login page, and signing in again failed.
7. Checked the Settings and Roles pages.

**Bugs found and fixed during the walkthrough:**
- An empty optional email was rejected as invalid. Fixed in the shared schemas, so blank optional fields count as "not given".
- Semi-transparent page background.
- The username prefix wrapped onto two lines.
- The role editor overflowed its card.

## 6. Decisions and deviations to review

| # | What | Why |
|---|---|---|
| 1 | Pinned to **NestJS 11, Prisma 6, Next.js 15, TypeScript 5.9** (latest patch of each) rather than NestJS 12, Prisma 7, Next 16 and TypeScript 7 | The newer majors arrived recently; these are proven together, and the schema was validated on Prisma 6. Upgrading is a follow-up |
| 2 | **npm workspaces** instead of pnpm (T1 said pnpm) | pnpm isn't installed and Node 26 no longer ships corepack. npm workspaces do the same job with no extra tool |
| 3 | **Zawgyi detector vendored** from google/myanmar-tools (Apache-2.0) | The npm package (1.2.0) is published without its compiled files and can't be loaded. Only detection is included: the API rejects Zawgyi and the form shows the message. The one-click converter (Part 2 §7.3) is deferred to M2, where product names make it matter |
| 4 | Dev ports **4100 (web) / 4101 (API)** | 3000, 3001 and 4000 are already used by other apps on this machine |
| 5 | shadcn/ui **"new-york" (Radix) style** instead of the CLI's new default "base-nova" (Base UI) | Radix is the widely used option. The default also generated an import that didn't resolve |
| 6 | Web **PostCSS override** (`^8.5.23`) | Next 15 bundles a PostCSS version with published advisories, and npm's only fix was upgrading to Next 16 |
| 7 | Test database is **created if missing and migrated, never reset** | Prisma refuses `migrate reset` when run by an AI agent. Tests use unique organizations, so no reset is needed |
| 8 | Settings is **one page with three cards** instead of three routes | Less navigation for the same content |
| 9 | One Nest `AppModule` with per-area folders, instead of a Nest module per area | Same organisation with less wiring. Can split later without moving code |
| 10 | Response shapes are **TypeScript types**; requests are Zod | Responses don't need runtime validation |

## 7. Outstanding issues

| Issue | Impact | Next step |
|---|---|---|
| **Nothing is committed** in either repo | — | Commit when you're happy with the milestone |
| `@zawyehtoo/shared` isn't published, so the web app links it from `../retailpos-api` | Web CI and the web Docker image can't install it yet | Repos live under the `zawyehtoo` account, so the package is `@zawyehtoo/shared` (renamed 2026-12-03 to match, as GitHub Packages requires). Next: push `Custom-POS-api`, tag `shared-v0.1.0`, give the `Custom-POS` repo read access to the package, then switch the web dependency to the published version |
| API image is 663 MB | Slower deploys | Trim (e.g. remove the Prisma CLI from the runtime image by migrating in a separate step) when deploying in M7 |
| Form pages load ~300 KB of JavaScript (Zod + Zawgyi model) | Fine for admin; the POS should stay leaner | Watch in M4. Lazy-load the Zawgyi model if needed |
| Access cache is per process (30 s) | With several API instances, a role change takes up to 30 s to reach the others | Fine for the single pilot instance (T6). Marked with a `ponytail:` comment |
| No audit log screen yet | The API endpoint exists | Not in M1's web scope; add with reports (M6) or earlier if wanted |
| Running `npm run build` while `npm run dev` runs breaks the dev server (shared `.next`) | Dev inconvenience only | Documented in the web README |

## 8. Acceptance criteria status

| Criterion | Status | Evidence |
|---|---|---|
| Owner can create an organization (PRD §5.1) | ✅ | `auth.test.ts` signup; browser |
| Owner receives organization owner permissions | ✅ | `/me` permissions `ALL` in test |
| An organization can create multiple stores | ✅ | `stores.test.ts`; browser |
| Users cannot access unauthorized organizations | ✅ | `cross-tenant.test.ts` |
| Users cannot access unauthorized stores | ✅ | `stores.test.ts`, `users.test.ts` (Store Manager scope) |
| Deactivated users cannot authenticate, and are cut off on the next request | ✅ | `auth.test.ts` deactivation; browser |
| Staff accounts can be created without email | ✅ | `auth.test.ts` (username, phone); browser |
| M1 exit: owner signs up, creates a second store and a cashier | ✅ | Browser walkthrough |
| M1 exit: cashier signs in and is forced to change password | ✅ | `auth.test.ts`; browser |
| M1 exit: deactivation blocks the next request | ✅ | `auth.test.ts`; browser |
| M1 exit: every M1 endpoint passes the cross-tenant test | ✅ | `cross-tenant.test.ts` with coverage check |
