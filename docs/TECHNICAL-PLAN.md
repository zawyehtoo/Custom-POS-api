# RetailPOS – Technical Plan, Part 1

**Based on:** `docs/PRD.md` v1.1 (approved 2026-12-02)
**Covers PRD §16 items:** 1. System architecture · 2. Database ERD · 3. Prisma schema
**Status:** Decisions T1–T8 settled 2026-12-02 (§5). Schema updated for Part 2 decisions P6 and P9. No application code has been written.

Part 2 (NestJS module structure, API contracts, frontend structure, screen specs, roadmap, testing strategy) follows once this part is approved, because those items depend on the schema.

Decisions that need your approval are marked **[T#]** and collected in §5.

---

## 1. System Architecture

### 1.1 Overview

```mermaid
flowchart LR
  subgraph Shop["Shop (browser, desktop/tablet)"]
    POS["POS UI"]
    ADMIN["Admin UI"]
  end

  subgraph AWS["AWS ap-southeast-1"]
    PROXY["Caddy<br/>TLS + path routing"]
    WEB["web<br/>Next.js"]
    API["api<br/>NestJS"]
    DB[("RDS PostgreSQL 16<br/>PITR backups")]
    S3[("S3<br/>product images")]
    SES["SES<br/>password reset email"]
    CW["CloudWatch<br/>logs + alarms"]
  end

  POS & ADMIN -->|HTTPS| PROXY
  PROXY -->|"/*"| WEB
  PROXY -->|"/api/*"| API
  API --> DB
  API -->|presigned URLs| S3
  API --> SES
  WEB & API --> CW
```

- **One site, one origin.** The web app and the API are served from the same domain (`/` and `/api`), so the refresh-token cookie can be `SameSite=Strict` and no CORS is needed (PRD §11).
- **Hosting [T6]:** for the pilot, one EC2 instance runs the `web`, `api` and `caddy` containers with Docker Compose. The database is managed RDS with point-in-time recovery, which meets the RPO ≤ 5 min target. The API is stateless, so moving to ECS or multiple instances later needs no code changes.
- **Images** are uploaded straight from the browser to S3 with presigned URLs. The API never proxies file bytes.

### 1.2 Repositories [T1: two repositories]

```
retailpos-api/          NestJS API. Owns the API contract
  src/                  API source
  prisma/               schema and migrations
  packages/shared/      published as @zawyehtoo/shared:
                        - pricing module (PRD §8), pure functions on decimal.js
                        - Zod schemas for every request and response body
                        - permission keys and default role matrix
                        - shared enums and types
  deploy/               Dockerfile, docker-compose.yml, Caddyfile (runs both images)
  docs/                 PRD, review, technical plan

retailpos-web/          Next.js (App Router): admin + POS
                        depends on @zawyehtoo/shared, pinned to an exact version
```

How the shared code reaches the web app:
- The API repo is a small pnpm workspace (the API plus `packages/shared`), so the API always uses the shared code from the same commit.
- `@zawyehtoo/shared` is published to a private npm registry (GitHub Packages if the code is hosted on GitHub) on every API release. The web repo pins an exact version and upgrades on purpose.
- Versions follow semver. Removing a field or tightening a rule is a major version.

Compatibility rules, because the two apps deploy separately:
- Within `/api/v1` the API only makes additive changes. A breaking change needs `/api/v2`, or a release in which the API first accepts both the old and new shapes.
- Deploy the API first, then the web app.
- If the web app runs an older pricing module, the server's `expectedTotal` check (PRD §5.4) rejects the sale with fresh totals, so a customer is never charged a wrong total.

**Validation [T2: shared Zod]:** request bodies are validated with the Zod schemas from `@zawyehtoo/shared` through one small Nest validation pipe. Frontend forms use the same schemas with React Hook Form. This satisfies the PRD's "DTO validation" without maintaining a second set of class-validator DTOs.

### 1.3 Backend request pipeline

```
HTTP request
 → JwtAuthGuard        verify access token → { userId, orgId }
 → TenantContext       load membership + role assignments (cached ~30 s),
                       reject if member inactive or org suspended,
                       store in AsyncLocalStorage
 → PermissionGuard     @RequirePermission('sale.create'):
                       does the user hold this permission in any scope?
 → ZodValidationPipe   validate body/query
 → Controller → Service
                       service calls ctx.assertStoreAccess(storeId, permission)
                       for store-scoped actions; list queries filter by
                       ctx.allowedStoreIds(permission)
 → Prisma (tenant-scoped client)
```

- The tenant context is read from the token only, never from the request body (PRD §11).
- Permissions are loaded per request from a short cache, so revocations and deactivations take effect within seconds (PRD §4.4). The cache is cleared on any role or member change.
- Store scoping is checked explicitly in services, because only the service knows which store an action touches (e.g. a sale's store comes from its session).

### 1.4 Tenant isolation (PRD D10, BR-020)

Three layers:

1. **Scoped Prisma client.** A Prisma client extension reads `orgId` from the request context and:
   - adds `organizationId` to the `where` of every read, update and delete on tenant-owned models (Prisma 5+ allows extra filters on `findUnique`/`update`/`delete`)
   - sets `organizationId` on every create, and rejects a create that names a different organization
   - throws if no tenant context exists

   Services only ever receive this scoped client. A separate, plainly named `unscopedPrisma` exists for login lookup, signup and platform scripts, and code review rejects any other use.
2. **Composite foreign keys.** Tenant-owned tables have `UNIQUE (id, organization_id)`, and child rows reference `(parent_id, organization_id)`. The database itself rejects a sale item pointing at another organization's variant (§3.3).
3. **Cross-tenant test suite.** For every endpoint, a test calls it with organization B's token and organization A's resource ids and expects 404 (PRD §15).

Raw SQL (needed for row locks, §1.6) bypasses the extension. It's only allowed in the inventory, checkout and session repositories, and must take `organizationId` as an explicit parameter.

### 1.5 Authentication

| Item | Design |
|---|---|
| Password hashing [T5] | Node's built-in `crypto.scrypt` with a per-user salt. No native dependency |
| Login identifier [T3] | One field accepting email, phone or username. Staff usernames are globally unique and created as `{orgSlug}.{name}` (e.g. `shwe.aye`) |
| Access token | JWT, 15 min, payload `{ sub: userId, org: orgId }`, held in memory by the web app |
| Refresh token | Random 256-bit value in an httpOnly, Secure, `SameSite=Strict` cookie scoped to `/api/auth`. Stored as a SHA-256 hash. Rotated on every use. Reusing a rotated token revokes all the user's tokens |
| Lockout | 5 failed logins → locked for 15 min. Audited |
| Password reset | Owner/admin by emailed single-use link (SHA-256 hashed token, 30 min). Staff reset by an admin |

### 1.6 Checkout transaction (PRD §5.4, BR-008)

`POST /api/sales` runs one interactive transaction at `READ COMMITTED` with a 10 s timeout:

1. **Idempotency.** If a sale with this `(organizationId, idempotencyKey)` exists, return it when the request hash matches, or `409 IDEMPOTENCY_KEY_REUSED` when it doesn't. Concurrent duplicates hit the unique constraint, and the loser returns the winner's sale.
2. **Lock the session.** `SELECT … FROM register_session WHERE id = $1 AND organization_id = $2 FOR UPDATE`. Verify it's `OPEN`, belongs to the user, and is in a store the user can sell in. Session close takes the same lock, so a sale and a close can't interleave.
3. **Load variants.** Reject archived products or variants.
4. **Price.** Run the shared pricing module (PRD §8). Compare with `expectedTotal` and return `409 TOTAL_MISMATCH` with fresh totals if they differ.
5. **Validate payments.** Applied amounts sum to the total. Change only on cash and ≤ tendered. References present where required.
6. **Allocate the number.** `UPDATE store_sequence SET next_sale_no = next_sale_no + 1 WHERE store_id = $1 RETURNING next_sale_no - 1`.
7. **Insert** the sale, items (with snapshots) and payments.
8. **Decrement stock**, for variants with `trackInventory`, in ascending variant-id order to avoid deadlocks:
   - Negative stock not allowed: `UPDATE inventory SET quantity = quantity - $n WHERE store_id = $s AND variant_id = $v AND quantity >= $n RETURNING quantity`. No row returned → roll back with `INSUFFICIENT_STOCK` naming the line.
   - Negative stock allowed: `INSERT … ON CONFLICT (store_id, variant_id) DO UPDATE SET quantity = inventory.quantity - $n RETURNING quantity`.
   - Insert a `SALE` stock movement with the returned balance.
9. **Insert the audit log** entry.
10. **Commit.** The receipt is rendered from the committed sale.

Stock receiving and adjustments use the same conditional-update pattern.

### 1.7 Money

- Columns are `NUMERIC(18,2)` (money) and `NUMERIC(12,3)` (quantities).
- Prisma returns `Decimal` (decimal.js) objects, which serialize to JSON as strings. The API never converts money to `number`.
- All arithmetic and rounding live in the pricing module of `@zawyehtoo/shared`. The backend result is authoritative, and the POS runs the same code to show totals before submitting.

### 1.8 POS resilience (PRD §11.1)

- The cart, including its idempotency key, is saved to `localStorage` on every change and restored on load.
- The idempotency key is created when the cashier presses **Complete** and kept until the server confirms. Retries reuse it.
- Failed or timed-out checkouts show "Sale not completed — retry" and never a receipt.

### 1.9 Observability and operations

- Structured JSON logs with request id, org id and user id → CloudWatch Logs.
- Alarms on API 5xx rate, checkout latency p95, and RDS CPU/storage.
- `pnpm platform <command>` scripts for platform operations (suspend organization, reset owner password).

---

## 2. Database ERD

Global (not tenant-owned): `User`, `RefreshToken`, `PasswordResetToken`, `Role`, `Permission`, `RolePermission`. Everything else carries `organizationId`.

```mermaid
erDiagram
  USER ||--o{ ORGANIZATION_MEMBER : "is member"
  ORGANIZATION ||--o{ ORGANIZATION_MEMBER : has
  ORGANIZATION_MEMBER ||--o{ USER_ROLE : "is assigned"
  ROLE ||--o{ USER_ROLE : grants
  ROLE ||--o{ ROLE_PERMISSION : has
  PERMISSION ||--o{ ROLE_PERMISSION : "is in"
  STORE |o--o{ USER_ROLE : "scopes (null = all)"

  ORGANIZATION ||--o{ STORE : owns
  ORGANIZATION ||--o{ PAYMENT_METHOD_SETTING : configures
  STORE ||--|| STORE_SEQUENCE : numbers
  STORE ||--o{ REGISTER : has
  REGISTER ||--o{ REGISTER_SESSION : runs
  REGISTER_SESSION ||--o{ CASH_MOVEMENT : records
  REGISTER_SESSION ||--o{ SALE : contains

  ORGANIZATION ||--o{ CATEGORY : has
  ORGANIZATION ||--o{ BRAND : has
  ORGANIZATION ||--o{ PRODUCT : has
  CATEGORY |o--o{ PRODUCT : groups
  BRAND |o--o{ PRODUCT : labels
  PRODUCT ||--|{ PRODUCT_VARIANT : "has 1+"
  PRODUCT_VARIANT ||--o{ PRODUCT_BARCODE : has

  STORE ||--o{ INVENTORY : stocks
  PRODUCT_VARIANT ||--o{ INVENTORY : "stocked as"
  STORE ||--o{ STOCK_MOVEMENT : logs
  PRODUCT_VARIANT ||--o{ STOCK_MOVEMENT : moves
  STORE ||--o{ INVENTORY_RECEIPT : receives
  INVENTORY_RECEIPT ||--|{ INVENTORY_RECEIPT_ITEM : lists
  INVENTORY_RECEIPT |o--o{ STOCK_MOVEMENT : causes
  SALE |o--o{ STOCK_MOVEMENT : causes

  ORGANIZATION ||--o{ CUSTOMER : has
  CUSTOMER |o--o{ SALE : buys
  SALE ||--|{ SALE_ITEM : lists
  PRODUCT_VARIANT ||--o{ SALE_ITEM : "sold as"
  SALE ||--|{ PAYMENT : "paid by"

  USER ||--o{ SALE : "rings up"
  USER ||--o{ REGISTER_SESSION : "opens/closes"
```

`AuditLog` has no foreign keys on purpose: log rows must stay readable regardless of what happens to the records they describe.

---

## 3. Prisma Schema

### 3.1 Conventions

- UUID primary keys (`@db.Uuid`), `timestamptz` timestamps, `NUMERIC` money and quantities.
- Tenant-owned parents expose `@@unique([id, organizationId])`. Required child relations use the composite pair. Relations that must also match a store use `(id, storeId, organizationId)`.
- Actor columns (cashier, opened by, received by…) are plain foreign keys to `User` **[T7]**. Their values always come from the authenticated token, never from request input.
- Nothing is hard-deleted. Records use `status` (`ACTIVE`/`ARCHIVED`), and financial records are append-only.

### 3.2 `schema.prisma`

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

// ─── Enums ──────────────────────────────────────────────

enum OrganizationStatus {
  ACTIVE
  SUSPENDED
}

enum MemberStatus {
  ACTIVE
  INACTIVE
}

enum RecordStatus {
  ACTIVE
  ARCHIVED
}

enum SessionStatus {
  OPEN
  CLOSED
}

enum CashMovementType {
  PAID_IN
  PAID_OUT
}

enum PaymentMethod {
  CASH
  KBZPAY
  WAVEPAY
  AYAPAY
  MMQR
  BANK_TRANSFER
  MPU
  CARD
  OTHER
}

enum DiscountType {
  PERCENT
  FIXED
}

enum StockMovementType {
  OPENING
  RECEIVE
  SALE
  ADJUSTMENT_IN
  ADJUSTMENT_OUT
}

enum AdjustmentReason {
  DAMAGED
  EXPIRED
  LOST_THEFT
  COUNT_CORRECTION
  OTHER
}

// ─── Identity (global) ──────────────────────────────────

model User {
  id                 String    @id @default(uuid()) @db.Uuid
  email              String?   @unique // stored lowercase
  phone              String?   @unique // E.164, e.g. +959xxxxxxxxx
  username           String?   @unique // staff: "{orgSlug}.{name}"
  name               String
  passwordHash       String
  mustChangePassword Boolean   @default(false) // set when an admin sets the password (P9)
  failedLoginCount   Int       @default(0)
  lockedUntil        DateTime? @db.Timestamptz
  createdAt          DateTime  @default(now()) @db.Timestamptz
  updatedAt          DateTime  @updatedAt @db.Timestamptz

  memberships         OrganizationMember[]
  refreshTokens       RefreshToken[]
  passwordResetTokens PasswordResetToken[]
  sessionsOpened      RegisterSession[]    @relation("SessionOpenedBy")
  sessionsClosed      RegisterSession[]    @relation("SessionClosedBy")
  cashMovements       CashMovement[]
  stockMovements      StockMovement[]
  receipts            InventoryReceipt[]
  sales               Sale[]
}

model RefreshToken {
  id             String    @id @default(uuid()) @db.Uuid
  userId         String    @db.Uuid
  organizationId String    @db.Uuid
  tokenHash      String    @unique
  expiresAt      DateTime  @db.Timestamptz
  revokedAt      DateTime? @db.Timestamptz
  replacedById   String?   @db.Uuid
  createdAt      DateTime  @default(now()) @db.Timestamptz

  user User @relation(fields: [userId], references: [id])

  @@index([userId])
}

model PasswordResetToken {
  id        String    @id @default(uuid()) @db.Uuid
  userId    String    @db.Uuid
  tokenHash String    @unique
  expiresAt DateTime  @db.Timestamptz
  usedAt    DateTime? @db.Timestamptz
  createdAt DateTime  @default(now()) @db.Timestamptz

  user User @relation(fields: [userId], references: [id])
}

// ─── Roles and permissions (global, seeded) [T4] ────────

model Role {
  id          String  @id @default(uuid()) @db.Uuid
  key         String  @unique // OWNER, ADMIN, STORE_MANAGER, CASHIER, INVENTORY_STAFF, ACCOUNTANT
  name        String
  storeScoped Boolean // true = must be assigned per store

  permissions RolePermission[]
  userRoles   UserRole[]
}

model Permission {
  key         String @id // e.g. "sale.create"
  description String

  roles RolePermission[]
}

model RolePermission {
  roleId        String @db.Uuid
  permissionKey String

  role       Role       @relation(fields: [roleId], references: [id])
  permission Permission @relation(fields: [permissionKey], references: [key])

  @@id([roleId, permissionKey])
}

// ─── Organization ───────────────────────────────────────

model Organization {
  id                    String             @id @default(uuid()) @db.Uuid
  name                  String
  slug                  String             @unique
  status                OrganizationStatus @default(ACTIVE)
  currency              String             @default("MMK") @db.Char(3)
  currencyPrecision     Int                @default(0)
  cashRoundingIncrement Int                @default(0) // 0 = off, 50, 100
  allowNegativeStock    Boolean            @default(false)
  createdAt             DateTime           @default(now()) @db.Timestamptz
  updatedAt             DateTime           @updatedAt @db.Timestamptz

  members        OrganizationMember[]
  paymentMethods PaymentMethodSetting[]
  stores         Store[]
  categories     Category[]
  brands         Brand[]
  products       Product[]
  customers      Customer[]
}

model OrganizationMember {
  organizationId String       @db.Uuid
  userId         String       @db.Uuid
  status         MemberStatus @default(ACTIVE)
  createdAt      DateTime     @default(now()) @db.Timestamptz
  updatedAt      DateTime     @updatedAt @db.Timestamptz

  organization Organization @relation(fields: [organizationId], references: [id])
  user         User         @relation(fields: [userId], references: [id])
  roles        UserRole[]

  @@id([organizationId, userId])
}

model UserRole {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String   @db.Uuid
  userId         String   @db.Uuid
  roleId         String   @db.Uuid
  storeId        String?  @db.Uuid // null = all stores; composite FK in SQL (§3.3)
  createdAt      DateTime @default(now()) @db.Timestamptz

  member OrganizationMember @relation(fields: [organizationId, userId], references: [organizationId, userId])
  role   Role               @relation(fields: [roleId], references: [id])
  store  Store?             @relation(fields: [storeId], references: [id])
  // uniqueness incl. null storeId enforced in SQL with NULLS NOT DISTINCT (§3.3)
}

model PaymentMethodSetting {
  organizationId String        @db.Uuid
  method         PaymentMethod
  enabled        Boolean       @default(true)
  label          String? // custom label, used for OTHER

  organization Organization @relation(fields: [organizationId], references: [id])

  @@id([organizationId, method])
}

// ─── Stores and registers ───────────────────────────────

model Store {
  id             String       @id @default(uuid()) @db.Uuid
  organizationId String       @db.Uuid
  code           String // used in transaction numbers, e.g. "YGN01"
  name           String
  address        String?
  phone          String?
  timezone       String       @default("Asia/Yangon")
  receiptHeader  String?
  receiptFooter  String?
  status         RecordStatus @default(ACTIVE)
  createdAt      DateTime     @default(now()) @db.Timestamptz
  updatedAt      DateTime     @updatedAt @db.Timestamptz

  organization   Organization       @relation(fields: [organizationId], references: [id])
  sequence       StoreSequence?
  registers      Register[]
  inventory      Inventory[]
  stockMovements StockMovement[]
  receipts       InventoryReceipt[]
  userRoles      UserRole[]

  @@unique([id, organizationId])
  @@unique([organizationId, code])
}

model StoreSequence {
  storeId        String @id @db.Uuid
  organizationId String @db.Uuid
  nextSaleNo     Int    @default(1)

  store Store @relation(fields: [storeId, organizationId], references: [id, organizationId])

  @@unique([storeId, organizationId])
}

model Register {
  id             String       @id @default(uuid()) @db.Uuid
  organizationId String       @db.Uuid
  storeId        String       @db.Uuid
  name           String
  status         RecordStatus @default(ACTIVE)
  createdAt      DateTime     @default(now()) @db.Timestamptz
  updatedAt      DateTime     @updatedAt @db.Timestamptz

  store    Store             @relation(fields: [storeId, organizationId], references: [id, organizationId])
  sessions RegisterSession[]

  @@unique([id, organizationId])
  @@unique([id, storeId, organizationId])
  @@unique([storeId, name])
}

model RegisterSession {
  id             String        @id @default(uuid()) @db.Uuid
  organizationId String        @db.Uuid
  storeId        String        @db.Uuid
  registerId     String        @db.Uuid
  status         SessionStatus @default(OPEN)
  openedById     String        @db.Uuid
  openedAt       DateTime      @default(now()) @db.Timestamptz
  openingCash    Decimal       @db.Decimal(18, 2)
  closedById     String?       @db.Uuid
  closedAt       DateTime?     @db.Timestamptz
  countedCash    Decimal?      @db.Decimal(18, 2)
  expectedCash   Decimal?      @db.Decimal(18, 2)
  difference     Decimal?      @db.Decimal(18, 2)
  forceClosed    Boolean       @default(false)
  closeNote      String?

  register      Register       @relation(fields: [registerId, storeId, organizationId], references: [id, storeId, organizationId])
  openedBy      User           @relation("SessionOpenedBy", fields: [openedById], references: [id])
  closedBy      User?          @relation("SessionClosedBy", fields: [closedById], references: [id])
  cashMovements CashMovement[]
  sales         Sale[]

  // one OPEN session per register and per user: partial unique indexes in SQL (§3.3)
  @@unique([id, organizationId])
  @@unique([id, storeId, organizationId])
  @@index([organizationId, storeId, openedAt])
}

model CashMovement {
  id             String           @id @default(uuid()) @db.Uuid
  organizationId String           @db.Uuid
  sessionId      String           @db.Uuid
  type           CashMovementType
  amount         Decimal          @db.Decimal(18, 2)
  reason         String
  idempotencyKey String
  createdById    String           @db.Uuid
  createdAt      DateTime         @default(now()) @db.Timestamptz

  session   RegisterSession @relation(fields: [sessionId, organizationId], references: [id, organizationId])
  createdBy User            @relation(fields: [createdById], references: [id])

  @@unique([organizationId, idempotencyKey])
}

// ─── Catalog ────────────────────────────────────────────

model Category {
  id             String       @id @default(uuid()) @db.Uuid
  organizationId String       @db.Uuid
  name           String
  status         RecordStatus @default(ACTIVE)
  createdAt      DateTime     @default(now()) @db.Timestamptz
  updatedAt      DateTime     @updatedAt @db.Timestamptz

  organization Organization @relation(fields: [organizationId], references: [id])
  products     Product[]

  @@unique([id, organizationId])
  @@unique([organizationId, name])
}

model Brand {
  id             String       @id @default(uuid()) @db.Uuid
  organizationId String       @db.Uuid
  name           String
  status         RecordStatus @default(ACTIVE)
  createdAt      DateTime     @default(now()) @db.Timestamptz
  updatedAt      DateTime     @updatedAt @db.Timestamptz

  organization Organization @relation(fields: [organizationId], references: [id])
  products     Product[]

  @@unique([id, organizationId])
  @@unique([organizationId, name])
}

model Product {
  id             String       @id @default(uuid()) @db.Uuid
  organizationId String       @db.Uuid
  name           String
  description    String?
  categoryId     String?      @db.Uuid // composite FK in SQL
  brandId        String?      @db.Uuid // composite FK in SQL
  unit           String       @default("pcs")
  imageKey       String? // S3 object key
  trackInventory Boolean      @default(true)
  status         RecordStatus @default(ACTIVE)
  createdAt      DateTime     @default(now()) @db.Timestamptz
  updatedAt      DateTime     @updatedAt @db.Timestamptz

  organization Organization     @relation(fields: [organizationId], references: [id])
  category     Category?        @relation(fields: [categoryId], references: [id])
  brand        Brand?           @relation(fields: [brandId], references: [id])
  variants     ProductVariant[]

  @@unique([id, organizationId])
  @@index([organizationId, categoryId])
  // trigram index on name for search: SQL (§3.3)
}

model ProductVariant {
  id             String       @id @default(uuid()) @db.Uuid
  organizationId String       @db.Uuid
  productId      String       @db.Uuid
  name           String? // null for a product's default variant
  sku            String
  price          Decimal      @db.Decimal(18, 2)
  cost           Decimal      @default(0) @db.Decimal(18, 2)
  isDefault      Boolean      @default(false)
  status         RecordStatus @default(ACTIVE)
  createdAt      DateTime     @default(now()) @db.Timestamptz
  updatedAt      DateTime     @updatedAt @db.Timestamptz

  product        Product                @relation(fields: [productId, organizationId], references: [id, organizationId])
  barcodes       ProductBarcode[]
  inventory      Inventory[]
  stockMovements StockMovement[]
  receiptItems   InventoryReceiptItem[]
  saleItems      SaleItem[]

  @@unique([id, organizationId])
  @@unique([organizationId, sku])
  @@index([productId])
}

model ProductBarcode {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String   @db.Uuid
  variantId      String   @db.Uuid
  code           String
  isInternal     Boolean  @default(false) // generated by the system
  createdAt      DateTime @default(now()) @db.Timestamptz

  variant ProductVariant @relation(fields: [variantId, organizationId], references: [id, organizationId])

  @@unique([organizationId, code])
}

// ─── Inventory ──────────────────────────────────────────

model Inventory {
  id                String   @id @default(uuid()) @db.Uuid
  organizationId    String   @db.Uuid
  storeId           String   @db.Uuid
  variantId         String   @db.Uuid
  quantity          Decimal  @default(0) @db.Decimal(12, 3)
  lowStockThreshold Decimal? @db.Decimal(12, 3)
  updatedAt         DateTime @updatedAt @db.Timestamptz

  store   Store          @relation(fields: [storeId, organizationId], references: [id, organizationId])
  variant ProductVariant @relation(fields: [variantId, organizationId], references: [id, organizationId])

  @@unique([storeId, variantId])
  @@index([organizationId, storeId])
}

model StockMovement {
  id             String            @id @default(uuid()) @db.Uuid
  organizationId String            @db.Uuid
  storeId        String            @db.Uuid
  variantId      String            @db.Uuid
  type           StockMovementType
  quantity       Decimal           @db.Decimal(12, 3) // signed: + in, - out
  balanceAfter   Decimal           @db.Decimal(12, 3)
  unitCost       Decimal?          @db.Decimal(18, 2)
  saleId         String?           @db.Uuid // composite FK in SQL
  receiptId      String?           @db.Uuid // composite FK in SQL
  reason         AdjustmentReason?
  note           String?
  actorId        String            @db.Uuid
  createdAt      DateTime          @default(now()) @db.Timestamptz

  store   Store             @relation(fields: [storeId, organizationId], references: [id, organizationId])
  variant ProductVariant    @relation(fields: [variantId, organizationId], references: [id, organizationId])
  sale    Sale?             @relation(fields: [saleId], references: [id])
  receipt InventoryReceipt? @relation(fields: [receiptId], references: [id])
  actor   User              @relation(fields: [actorId], references: [id])

  @@index([organizationId, storeId, variantId, createdAt])
}

model InventoryReceipt {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String   @db.Uuid
  storeId        String   @db.Uuid
  supplierName   String?
  reference      String? // supplier invoice number
  note           String?
  receivedById   String   @db.Uuid
  receivedAt     DateTime @default(now()) @db.Timestamptz

  store          Store                  @relation(fields: [storeId, organizationId], references: [id, organizationId])
  receivedBy     User                   @relation(fields: [receivedById], references: [id])
  items          InventoryReceiptItem[]
  stockMovements StockMovement[]

  @@unique([id, organizationId])
  @@index([organizationId, storeId, receivedAt])
}

model InventoryReceiptItem {
  id             String  @id @default(uuid()) @db.Uuid
  organizationId String  @db.Uuid
  receiptId      String  @db.Uuid
  variantId      String  @db.Uuid
  quantity       Decimal @db.Decimal(12, 3)
  unitCost       Decimal @db.Decimal(18, 2)

  receipt InventoryReceipt @relation(fields: [receiptId, organizationId], references: [id, organizationId])
  variant ProductVariant   @relation(fields: [variantId, organizationId], references: [id, organizationId])
}

// ─── Customers ──────────────────────────────────────────

model Customer {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String   @db.Uuid
  name           String
  phone          String? // E.164
  email          String?
  address        String?
  note           String?
  createdAt      DateTime @default(now()) @db.Timestamptz
  updatedAt      DateTime @updatedAt @db.Timestamptz

  organization Organization @relation(fields: [organizationId], references: [id])
  sales        Sale[]

  @@unique([id, organizationId])
  @@unique([organizationId, phone]) // multiple NULL phones allowed
}

// ─── Sales ──────────────────────────────────────────────

model Sale {
  id                 String        @id @default(uuid()) @db.Uuid
  organizationId     String        @db.Uuid
  storeId            String        @db.Uuid
  sessionId          String        @db.Uuid
  cashierId          String        @db.Uuid
  customerId         String?       @db.Uuid // composite FK in SQL
  seq                Int // per-store sequence
  number             String // "{STORE_CODE}-{000001}"
  subtotal           Decimal       @db.Decimal(18, 2)
  cartDiscountType   DiscountType?
  cartDiscountValue  Decimal?      @db.Decimal(18, 2)
  discountTotal      Decimal       @db.Decimal(18, 2)
  roundingAdjustment Decimal       @default(0) @db.Decimal(18, 2)
  total              Decimal       @db.Decimal(18, 2)
  currency           String        @db.Char(3)
  // snapshots (PRD §9)
  storeName          String
  storeCode          String
  registerName       String
  cashierName        String
  customerName       String?
  customerPhone      String?
  note               String?
  idempotencyKey     String
  requestHash        String
  createdAt          DateTime      @default(now()) @db.Timestamptz

  session        RegisterSession @relation(fields: [sessionId, storeId, organizationId], references: [id, storeId, organizationId])
  cashier        User            @relation(fields: [cashierId], references: [id])
  customer       Customer?       @relation(fields: [customerId], references: [id])
  items          SaleItem[]
  payments       Payment[]
  stockMovements StockMovement[]

  @@unique([id, organizationId])
  @@unique([organizationId, idempotencyKey])
  @@unique([storeId, seq])
  @@index([organizationId, storeId, createdAt])
  @@index([organizationId, number])
  @@index([organizationId, customerId])
}

model SaleItem {
  id                String        @id @default(uuid()) @db.Uuid
  organizationId    String        @db.Uuid
  saleId            String        @db.Uuid
  variantId         String        @db.Uuid
  // snapshots
  productName       String
  variantName       String?
  sku               String
  barcode           String?
  categoryName      String?
  unitPrice         Decimal       @db.Decimal(18, 2)
  unitCost          Decimal       @db.Decimal(18, 2)
  quantity          Decimal       @db.Decimal(12, 3)
  lineDiscountType  DiscountType?
  lineDiscountValue Decimal?      @db.Decimal(18, 2)
  lineDiscount      Decimal       @default(0) @db.Decimal(18, 2)
  cartDiscountAlloc Decimal       @default(0) @db.Decimal(18, 2)
  lineTotal         Decimal       @db.Decimal(18, 2)

  sale    Sale           @relation(fields: [saleId, organizationId], references: [id, organizationId])
  variant ProductVariant @relation(fields: [variantId, organizationId], references: [id, organizationId])

  @@index([saleId])
  @@index([organizationId, variantId])
}

model Payment {
  id             String        @id @default(uuid()) @db.Uuid
  organizationId String        @db.Uuid
  saleId         String        @db.Uuid
  method         PaymentMethod
  amount         Decimal       @db.Decimal(18, 2) // applied to the sale
  tendered       Decimal?      @db.Decimal(18, 2) // cash only
  change         Decimal?      @db.Decimal(18, 2) // cash only
  reference      String?
  createdAt      DateTime      @default(now()) @db.Timestamptz

  sale Sale @relation(fields: [saleId, organizationId], references: [id, organizationId])

  @@index([saleId])
  @@index([organizationId, reference])
}

// ─── Audit ──────────────────────────────────────────────

model AuditLog {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String?  @db.Uuid // null for e.g. failed login with unknown identifier
  storeId        String?  @db.Uuid
  actorId        String?  @db.Uuid
  action         String // e.g. "product.price_changed"
  resourceType   String
  resourceId     String?
  before         Json?
  after          Json?
  ipAddress      String?
  createdAt      DateTime @default(now()) @db.Timestamptz

  @@index([organizationId, createdAt])
  @@index([organizationId, resourceType, resourceId])
}
```

### 3.3 Constraints added with raw SQL in migrations

Prisma's schema language can't express these, so the first migration appends them by hand. `prisma db push` must never be used against shared databases, because it would skip them.

```sql
-- One OPEN session per register and per user (PRD §5.5, BR-024)
CREATE UNIQUE INDEX register_session_one_open_per_register
  ON "RegisterSession" ("registerId") WHERE status = 'OPEN';
CREATE UNIQUE INDEX register_session_one_open_per_user
  ON "RegisterSession" ("openedById") WHERE status = 'OPEN';

-- At most one CASH payment per sale (Part 2, P6)
CREATE UNIQUE INDEX payment_one_cash_per_sale
  ON "Payment" ("saleId") WHERE method = 'CASH';

-- Composite tenant FKs for optional relations (Prisma requires all-or-nothing
-- optionality on composite relations, so these are single-column in the schema)
ALTER TABLE "Product"       ADD FOREIGN KEY ("categoryId", "organizationId") REFERENCES "Category" (id, "organizationId");
ALTER TABLE "Product"       ADD FOREIGN KEY ("brandId", "organizationId")    REFERENCES "Brand" (id, "organizationId");
ALTER TABLE "Sale"          ADD FOREIGN KEY ("customerId", "organizationId") REFERENCES "Customer" (id, "organizationId");
ALTER TABLE "StockMovement" ADD FOREIGN KEY ("saleId", "organizationId")     REFERENCES "Sale" (id, "organizationId");
ALTER TABLE "StockMovement" ADD FOREIGN KEY ("receiptId", "organizationId")  REFERENCES "InventoryReceipt" (id, "organizationId");
ALTER TABLE "UserRole"      ADD FOREIGN KEY ("storeId", "organizationId")    REFERENCES "Store" (id, "organizationId");

-- One assignment per (member, role, store), treating NULL store as a value (PostgreSQL 15+)
CREATE UNIQUE INDEX user_role_unique
  ON "UserRole" ("organizationId", "userId", "roleId", "storeId") NULLS NOT DISTINCT;

-- Sanity checks
ALTER TABLE "ProductVariant" ADD CHECK (price >= 0 AND cost >= 0);
ALTER TABLE "SaleItem"       ADD CHECK (quantity > 0 AND "lineTotal" >= 0);
ALTER TABLE "Payment"        ADD CHECK (amount > 0);
ALTER TABLE "CashMovement"   ADD CHECK (amount > 0);
ALTER TABLE "Sale"           ADD CHECK (total >= 0);

-- Fast name/SKU search (PRD §11: < 500 ms)
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX product_name_trgm ON "Product" USING gin (name gin_trgm_ops);
CREATE INDEX variant_sku_trgm  ON "ProductVariant" USING gin (sku gin_trgm_ops);
```

### 3.4 Seed data

- `Permission`: every key from PRD §4.2.
- `Role` and `RolePermission`: the six roles and the matrix from PRD §4.3.
- On organization signup (application code, not seed): the Owner membership and role, `PaymentMethodSetting` rows for all nine methods, the first store and its `StoreSequence` row.

### 3.5 How the schema maps to the PRD

| PRD requirement | Where it's enforced |
|---|---|
| SKU unique per organization (BR-005) | `ProductVariant @@unique([organizationId, sku])` |
| Barcode unique per organization | `ProductBarcode @@unique([organizationId, code])` |
| Stock per store and variant (BR-006) | `Inventory @@unique([storeId, variantId])` |
| One open session per register/user (BR-024) | Partial unique indexes (§3.3) |
| Idempotent checkout (BR-019) | `Sale @@unique([organizationId, idempotencyKey])` |
| Gapless per-store numbers | `StoreSequence` + `Sale @@unique([storeId, seq])` |
| Sale belongs to its session's store | Composite FK `(sessionId, storeId, organizationId)` |
| Cross-tenant references impossible (BR-020) | Composite FKs throughout (§3.1, §3.3) |
| Historical snapshots (BR-016) | Snapshot columns on `Sale` and `SaleItem` |
| Cost kept for future profit reports | `SaleItem.unitCost` |
| Future refunds of MVP sales | `SaleItem.cartDiscountAlloc` + `lineTotal` |

---

## 4. Things This Part Deliberately Leaves Out

- **No `Sale.status` column.** Every MVP sale is completed. Voids will add one later with a default of `COMPLETED`, which is a simple migration.
- **No tax columns.** Tax is a future feature (PRD D15). Adding them later with default 0 leaves MVP sales correct.
- **No generic idempotency table.** Sales and cash movements carry their own key. Session open and close are idempotent by nature [T8].
- **No Row-Level Security.** Post-MVP hardening (PRD §14).

---

## 5. Decisions Requiring Your Approval

**Outcome (2026-12-02):** T1 changed by the owner to two separate repositories (§1.2). T2–T8 approved as recommended. T8 is applied to PRD §10.

| # | Decision | Recommendation | Why |
|---|---|---|---|
| T1 | Repository layout | **Owner's decision:** two repositories, `retailpos-api` and `retailpos-web`. Shared code is published from the API repo as `@zawyehtoo/shared` (§1.2) | Original recommendation was a single pnpm workspace repo |
| T2 | Request validation | Zod schemas in `packages/shared` used by both the API and frontend forms, instead of class-validator DTOs | One definition per request shape. The frontend already uses Zod (PRD §2) |
| T3 | Staff usernames | Globally unique, created as `{orgSlug}.{name}` (e.g. `shwe.aye`). Login accepts email, phone or username in one field | Users are global (D1), so plain usernames like "cashier1" would collide between businesses |
| T4 | Roles storage | The six roles and their permissions are global seeded rows, not copied per organization | No custom roles in the MVP. A custom-role feature adds an optional `organizationId` later. *Done by D16 (2026-12-03): see `milestones/M1.5-REPORT.md`* |
| T5 | Password hashing | Node's built-in `crypto.scrypt` | Secure, memory-hard, and no native dependency to break Docker builds |
| T6 | Pilot hosting | AWS Singapore (`ap-southeast-1`): RDS PostgreSQL 16 with PITR, one EC2 instance running the containers via Docker Compose behind Caddy, S3, SES | Lowest cost and operations for a pilot. RDS covers the backup target. Move to ECS when one instance isn't enough |
| T7 | Actor foreign keys | Columns like cashier and "received by" are plain FKs to `User`. All tenant data relations use composite FKs | Actor ids come only from the token, so a composite FK adds verbosity without adding safety |
| T8 | Session open/close idempotency | No stored key. Opening returns the existing open session for the same user and register. Closing an already-closed session returns it unchanged. **This changes PRD §10**, which lists the `Idempotency-Key` header as required for these two calls | The one-open-session constraint already makes retries safe, so a key table adds nothing |

After approval, Part 2 covers: NestJS module structure, API contracts (request/response shapes and error codes), frontend structure, screen specifications, implementation roadmap and testing strategy.
