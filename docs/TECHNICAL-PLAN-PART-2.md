# RetailPOS – Technical Plan, Part 2

**Based on:** `docs/PRD.md` v1.1 and `docs/TECHNICAL-PLAN.md` (Part 1, decisions T1–T8 settled)
**Covers PRD §16 items:** 4. NestJS module structure · 5. API contracts · 6. Frontend structure · 7. Screen specifications · 8. Implementation roadmap · 9. Testing strategy
**Status:** P1–P14 approved by owner on 2026-12-02. Schema changes (§7.6) applied to Part 1, and PRD updated. No application code has been written.

Section numbers continue from Part 1. Decisions that need approval are marked **[P#]** and collected in §12.

---

## 6. NestJS Module Structure (`retailpos-api`)

### 6.1 Folder layout

```
retailpos-api/
  package.json, pnpm-workspace.yaml
  prisma/
    schema.prisma
    migrations/            generated SQL + hand-written constraints (Part 1 §3.3)
    seed.ts                permissions, roles, role matrix
  packages/shared/         published as @zawyehtoo/shared
    src/
      pricing/             calculateCart(), allocate(), roundMoney() + tests
      schemas/             Zod request/response schemas, one file per module
      permissions.ts       permission keys, default role matrix
      errors.ts            error code catalogue (§7.2)
      enums.ts
      index.ts
  src/
    main.ts
    app.module.ts
    config.ts              environment variables parsed with Zod at startup
    common/
      context/             AsyncLocalStorage request context, TenantContextGuard
      auth/                JwtAuthGuard, @Public()
      permissions/         @RequirePermission(), PermissionGuard, assertStoreAccess()
      validation/          ZodValidationPipe
      errors/              AppError, global exception filter (error envelope)
      prisma/              PrismaService (unscoped), tenant-scoped client extension
      pagination.ts
    modules/
      auth/                register, login, refresh, logout, password reset/change, me
      organizations/       organization profile, settings, payment methods
      stores/
      users/               members, role assignments, activation, password reset by admin
      roles/               read-only role list
      catalog/             products, variants, barcodes, categories, brands, search, lookup
      imports/             CSV product import
      uploads/             S3 presigned upload URLs
      inventory/           InventoryLedger, stock list, opening stock, receipts, adjustments, movements
      registers/           registers, sessions, cash movements, SessionLock
      sales/               checkout, sales list/detail, payment reference check
      customers/
      reports/             dashboard, sales/inventory/session reports, CSV
      audit/               AuditService, audit log list
    scripts/
      platform.ts          suspend organization, reset owner password
  test/
    factories.ts           plain functions: createOrg(), createStore(), createVariant()...
    integration/
    concurrency/
```

### 6.2 Module rules

- **No repository layer.** Services use the tenant-scoped Prisma client directly. Raw SQL lives only in `inventory/ledger.sql.ts`, `registers/session-lock.sql.ts` and `sales/sequence.sql.ts` (Part 1 §1.4).
- **Each module has one controller and one service** unless it is genuinely bigger (catalog, inventory, registers).
- **Three shared services carry the cross-module rules**, so each rule is written once:

| Service | Used by | Responsibility |
|---|---|---|
| `InventoryLedger.apply(tx, storeId, lines)` | opening stock, receipts, adjustments, imports, checkout | Conditional stock update in variant-id order, negative-stock rule, stock movement rows with balance |
| `SessionLock.lockOpen(tx, sessionId)` | checkout, cash movements, session close | `SELECT … FOR UPDATE`, checks the session is open and belongs to the caller (or the caller can force close) |
| `AuditService.record(tx, entry)` | every module | Writes the audit row inside the caller's transaction |

- **Module dependencies point one way:** `sales → registers, inventory, catalog, customers, audit`. `inventory → catalog, audit`. Nothing depends on `sales` or `reports`.
- **Libraries beyond NestJS and Prisma:** `@nestjs/jwt` (tokens), `@nestjs/throttler` (login and reset rate limits), `@aws-sdk/client-s3` + `s3-request-presigner`, `@aws-sdk/client-sesv2`, `csv-parse` (import), `myanmar-tools` (Zawgyi detection). Logging uses Nest's built-in logger in JSON mode. Configuration uses Zod, not `@nestjs/config`.

---

## 7. API Contracts

The Zod schemas in `@zawyehtoo/shared` are the exact contract. This section defines the shapes, rules and errors they must implement.

### 7.1 Conventions

| Topic | Rule |
|---|---|
| Base URL | `/api/v1` |
| Format | JSON, camelCase |
| Authentication | `Authorization: Bearer <accessToken>`. Refresh token in an httpOnly cookie (Part 1 §1.5) |
| Money and quantities | Decimal **strings**, e.g. `"25000"`, `"2"`. Never JSON numbers |
| Timestamps | ISO 8601 UTC, e.g. `"2026-12-02T04:15:00.000Z"` |
| Date filters | `from` / `to` as `YYYY-MM-DD`, inclusive, interpreted in the store's timezone (Asia/Yangon when several stores are selected). Maximum range 366 days |
| Pagination **[P5]** | `?page=1&pageSize=50` (max 200). Response: `{ data: T[], page, pageSize, total }` |
| Archiving **[P1]** | `PATCH { status: "ARCHIVED" \| "ACTIVE" }` on stores, registers, products, variants, categories and brands |
| Idempotency | `Idempotency-Key: <uuid>` header required on `POST /sales` and `POST /sessions/:id/cash-movements` |
| Errors | `{ "error": { "code": "INSUFFICIENT_STOCK", "message": "…", "details": … } }` |
| Other organizations' resources | 404, never 403 |

### 7.2 Error codes

| HTTP | Code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Body or query fails the Zod schema. `details`: `[{ path, message }]` |
| 401 | `UNAUTHENTICATED` | Missing, invalid or expired access token |
| 401 | `INVALID_CREDENTIALS` | Wrong identifier or password (same message for both) |
| 401 | `PASSWORD_CHANGE_REQUIRED` | Staff must change their temporary password first **[P9]** |
| 403 | `FORBIDDEN` | Missing permission |
| 403 | `STORE_ACCESS_DENIED` | Permission held, but not for this store |
| 404 | `NOT_FOUND` | Resource missing or belongs to another organization |
| 409 | `DUPLICATE` | Unique value already used. `details`: `{ field }` (SKU, barcode, store code, phone, username…) |
| 409 | `ROLE_ESCALATION` | Granting permissions the caller doesn't hold |
| 409 | `LAST_OWNER` | Removing or deactivating the last active Owner |
| 409 | `REGISTER_IN_USE` | Register has an open session owned by someone else |
| 409 | `USER_HAS_OPEN_SESSION` | Caller already has an open session elsewhere. `details`: `{ sessionId, registerName }` |
| 409 | `SESSION_NOT_OPEN` | Session closed |
| 409 | `SESSION_NOT_OWNED` | Selling or moving cash on someone else's session |
| 409 | `HAS_OPEN_SESSIONS` | Archiving a store or register that has an open session |
| 409 | `ARCHIVED_ITEM` | Archived product or variant in the cart. `details`: `{ variantIds }` |
| 409 | `INSUFFICIENT_STOCK` | `details`: `[{ variantId, requested, available }]` |
| 409 | `TOTAL_MISMATCH` | `expectedTotal` ≠ server total. `details`: full server totals |
| 409 | `PAYMENT_MISMATCH` | Payments don't sum to the total, change on non-cash, or change > tendered |
| 409 | `REFERENCE_REQUIRED` | Digital payment without a reference. `details`: `{ paymentIndex }` |
| 409 | `DISCOUNT_NOT_ALLOWED` | Discount sent without `discount.apply` |
| 409 | `IDEMPOTENCY_KEY_REUSED` | Same key, different request body |
| 409 | `OPENING_STOCK_EXISTS` | Opening stock already recorded for this store and variant **[P7]** |
| 413 | `FILE_TOO_LARGE` | Import or upload above the limit |
| 429 | `RATE_LIMITED` | Too many requests, or account temporarily locked |
| 503 | `UPLOADS_NOT_CONFIGURED` | Image upload requested on a server without S3 settings *(added in M2)* |

### 7.3 Critical contracts

Types below are written in TypeScript notation. `Money` and `Qty` are decimal strings, and `Id` is a UUID string.

#### Authentication

```ts
// POST /auth/register   (public) → 201, sets refresh cookie
{ organizationName: string; organizationSlug: string;   // 3–30, a–z 0–9 -
  ownerName: string; email: string; password: string;    // password 8–128 chars
  firstStore: { name: string; code: string } }           // code 2–10, A–Z 0–9
→ { accessToken: string; expiresIn: number; me: Me }

// POST /auth/login      (public, rate-limited) → 200, sets refresh cookie
{ identifier: string; password: string }                 // email, phone or username
→ { accessToken: string; expiresIn: number; me: Me }

// POST /auth/refresh    (cookie) → { accessToken, expiresIn }
// POST /auth/logout     → 204, revokes token, clears cookie
// POST /auth/password-reset/request  { email } → 204 (always, no account enumeration)
// POST /auth/password-reset/confirm  { token, newPassword } → 204
// POST /auth/change-password         { currentPassword, newPassword } → 204

// GET /me
type Me = {
  user: { id: Id; name: string; email?: string; phone?: string; username?: string;
          mustChangePassword: boolean };
  organization: { id: Id; name: string; slug: string; currency: "MMK";
                  cashRoundingIncrement: 0 | 50 | 100; allowNegativeStock: boolean };
  stores: { id: Id; code: string; name: string; timezone: string }[];   // accessible stores
  permissions: Record<PermissionKey, "ALL" | Id[]>;  // "ALL" = every store; Id[] = these stores
}
```

#### Checkout

```ts
// POST /sales   permission: sale.create   header: Idempotency-Key
{
  sessionId: Id;
  customerId?: Id;
  items: {                                   // 1–200 lines, each variant at most once [P6]
    variantId: Id;
    quantity: Qty;                           // whole number > 0 in the MVP
    discount?: { type: "PERCENT" | "FIXED"; value: Money };
  }[];
  cartDiscount?: { type: "PERCENT" | "FIXED"; value: Money };
  payments: {                                // 1–10 payments, at most one CASH [P6]
    method: PaymentMethod;
    amount: Money;                           // applied to the sale
    tendered?: Money;                        // CASH only, ≥ amount
    reference?: string;                      // required for KBZPAY, WAVEPAY, AYAPAY, MMQR, BANK_TRANSFER
  }[];
  expectedTotal: Money;                      // total shown to the cashier
  note?: string;                             // ≤ 500 chars
}
→ 201 Sale          // a replay with the same key and body returns 200 with the original Sale

type Sale = {
  id: Id; number: string; createdAt: string;
  store: { id: Id; code: string; name: string };
  sessionId: Id; registerName: string;
  cashier: { id: Id; name: string };
  customer: { id: Id; name: string; phone?: string } | null;
  items: {
    id: Id; variantId: Id; productName: string; variantName?: string;
    sku: string; barcode?: string; unitPrice: Money; quantity: Qty;
    lineDiscount: Money; cartDiscountAlloc: Money; lineTotal: Money;
    unitCost?: Money;                         // only with product.view_cost
  }[];
  subtotal: Money; discountTotal: Money; roundingAdjustment: Money; total: Money;
  payments: { method: PaymentMethod; amount: Money; tendered?: Money; change?: Money;
              reference?: string }[];
  note?: string;
}
```

Rules:
- `quantity`, `amount`, `tendered` > 0. Percent discounts are 0–100. Fixed discounts can't exceed the amount they apply to.
- The server prices the cart with the shared pricing module and compares the result with `expectedTotal`. A mismatch returns `TOTAL_MISMATCH` with the server's totals.
- Cash rounding applies only when every payment is cash.
- `change = tendered − amount` and is stored on the cash payment.
- Errors: `VALIDATION_ERROR`, `FORBIDDEN`, `STORE_ACCESS_DENIED`, `DISCOUNT_NOT_ALLOWED`, `NOT_FOUND`, `SESSION_NOT_OPEN`, `SESSION_NOT_OWNED`, `ARCHIVED_ITEM`, `INSUFFICIENT_STOCK`, `TOTAL_MISMATCH`, `PAYMENT_MISMATCH`, `REFERENCE_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`.

```ts
// GET /payments/reference-check?reference=…   permission: sale.create  [P14]
→ { used: boolean; sales: { id: Id; number: string; createdAt: string; method: PaymentMethod }[] }  // max 5
```

The POS calls this as the cashier types a reference and shows a warning before the sale completes. It never blocks.

#### Register sessions

```ts
// POST /registers/:registerId/sessions/open   permission: register.open
{ openingCash: Money }
→ 201 Session        // 200 with the existing session if the caller already has this register open
// Errors: REGISTER_IN_USE, USER_HAS_OPEN_SESSION, NOT_FOUND, STORE_ACCESS_DENIED

// GET /sessions/current  → { session: Session | null }   (never includes expected cash: blind close)

// POST /sessions/:id/cash-movements   permission: cash.movement   header: Idempotency-Key
{ type: "PAID_IN" | "PAID_OUT"; amount: Money; reason: string }   // reason 3–200 chars
→ 201 CashMovement

// POST /sessions/:id/close   permission: register.close (own session)
{ countedCash: Money; note?: string }
→ 200 ClosedSession  // closing an already-closed session returns it unchanged (T8)

// POST /sessions/:id/force-close   permission: register.force_close
{ countedCash: Money; note: string }          // note required
→ 200 ClosedSession

type Session = { id: Id; status: "OPEN" | "CLOSED"; store: { id: Id; code: string; name: string };
                 register: { id: Id; name: string }; openedBy: { id: Id; name: string };
                 openedAt: string; openingCash: Money };
type ClosedSession = Session & {
  closedAt: string; closedBy: { id: Id; name: string }; forceClosed: boolean;
  summary: { openingCash: Money; cashSales: Money; paidIn: Money; paidOut: Money;
             expectedCash: Money; countedCash: Money; difference: Money;
             salesCount: number; totalsByMethod: { method: PaymentMethod; amount: Money }[] };
  cashMovements: CashMovement[];
}
```

#### Inventory

```ts
// POST /inventory/opening   permission: inventory.adjust   [P7]
{ storeId: Id; lines: { variantId: Id; quantity: Qty }[] }      // 1–500 lines
→ 201 { movements: StockMovement[] }     // OPENING_STOCK_EXISTS if the store+variant has any movement

// POST /inventory/receipts   permission: inventory.receive   [P13: server time]
{ storeId: Id; supplierName?: string; reference?: string; note?: string;
  items: { variantId: Id; quantity: Qty; unitCost: Money }[] }  // 1–500 items
→ 201 Receipt            // also sets each variant's cost to unitCost (PRD §5.6)

// POST /inventory/adjustments   permission: inventory.adjust
{ storeId: Id; reason: AdjustmentReason; note?: string;          // note required for OTHER
  lines: { variantId: Id; quantityChange: Qty }[] }              // signed, ≠ 0
→ 201 { movements: StockMovement[] }   // INSUFFICIENT_STOCK if a decrease breaks the negative-stock rule

// PUT /inventory/thresholds   permission: inventory.adjust
{ storeId: Id; variantId: Id; lowStockThreshold: Qty | null } → 200

type StockMovement = { id: Id; createdAt: string; type: StockMovementType;
  variant: { id: Id; sku: string; productName: string; variantName?: string };
  quantity: Qty; balanceAfter: Qty; unitCost?: Money; reason?: AdjustmentReason; note?: string;
  reference?: { type: "SALE" | "RECEIPT"; id: Id; number?: string };
  actor: { id: Id; name: string } };
```

Variants whose product has `trackInventory = false` are rejected from all inventory endpoints with `VALIDATION_ERROR`.

#### Catalog

```ts
// POST /products   permission: product.create
{ name: string; description?: string; categoryId?: Id; brandId?: Id;
  unit?: string; trackInventory?: boolean; imageKey?: string;
  variants: {                                     // 1–100; a single variant with no name = default variant
    name?: string; sku?: string;                  // blank SKU → generated [P2]
    price: Money; cost?: Money;                   // cost needs product.view_cost
    barcodes?: string[];                          // 0–5 codes
  }[] }
→ 201 Product

// GET /variants/search?q=&storeId=&limit=20   permission: pos.access or product.view
→ { data: { variantId: Id; productName: string; variantName?: string; sku: string;
            barcodes: string[]; price: Money; unit: string; imageUrl?: string;
            quantity?: Qty }[] }    // quantity when storeId given; active items only

// GET /variants/lookup?code=&storeId=   exact barcode or SKU match → one variant (same shape) or 404

// POST /variants/:id/barcodes   permission: product.update
{ code?: string }     // omit to generate an internal EAN-13 starting with "20" [P3]
→ 201 { id: Id; code: string; isInternal: boolean }

// POST /uploads/product-image   permission: product.update
{ contentType: "image/jpeg" | "image/png" | "image/webp"; size: number }   // ≤ 2 MB
→ { uploadUrl: string; imageKey: string; expiresIn: number }                // presigned PUT [P4]
```

All name fields on catalog, customer and user endpoints are checked for Zawgyi. Zawgyi input is rejected with `VALIDATION_ERROR` (`details[].message`: "Text looks like Zawgyi. Please convert to Unicode."). The web app offers a one-click conversion before submitting.

#### Product import

```
POST /products/import?mode=validate|commit&storeId=<optional>     permission: product.import
Content-Type: multipart/form-data; file=<csv>      UTF-8, ≤ 5 MB, ≤ 5,000 rows

Columns: product_name*, variant_name, sku, barcode, price*, cost, category, brand, unit, opening_qty
```

- Rows sharing a `product_name` become one product. A product with one row and no `variant_name` gets a default variant.
- Unknown categories and brands are created.
- An existing SKU or barcode is an error. Updating products by import is out of scope.
- `opening_qty` needs `storeId` and records opening stock in that store.
- `validate` returns `{ rows, validRows, errors: [{ row, column, message }], preview: first 20 products }`.
- `commit` re-validates and writes everything in one transaction, or nothing: `{ productsCreated, variantsCreated, openingStockLines }`.
- `GET /products/import/template` returns a CSV with the header row and two example rows.

#### Reports

```ts
// GET /dashboard?storeId=&from=&to=   permission: dashboard.view
→ { today: { netSales: Money; transactions: number };
    series: { date: string; netSales: Money; transactions: number }[];      // one point per day
    byStore: { storeId: Id; storeName: string; netSales: Money; transactions: number }[];
    byPaymentMethod: { method: PaymentMethod; amount: Money; count: number }[];
    lowStock: { count: number; top: { variantId: Id; name: string; storeName: string;
                                      quantity: Qty; threshold: Qty }[] } }   // top 10

// GET /reports/sales?groupBy=day|store|cashier|product|paymentMethod&storeId=&from=&to=&format=json|csv
→ { rows: { key: string; label: string; transactions: number; quantity?: Qty;
            grossSales: Money; discounts: Money; netSales: Money }[];
    totals: { …same fields } }
```

- `groupBy=paymentMethod` reports **amounts collected** per method, which include cash rounding adjustments. Its total can differ from net sales by the rounding amount. The report says so in a footnote.
- CSV exports are UTF-8 **with a byte-order mark**, so Excel shows Burmese text correctly [P12].
- `GET /reports/inventory` and `GET /reports/sessions` follow the same pattern.

### 7.4 Endpoint index

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | /me | any authenticated | §7.3 |
| GET / PATCH | /organizations/me | organization.view / organization.update | `{ name }` |
| GET / PATCH | /settings | organization.view / settings.update | `{ cashRoundingIncrement, allowNegativeStock }` |
| GET | /payment-methods | any authenticated | |
| PATCH | /payment-methods/:method | settings.update | `{ enabled?, label? }`. CASH can't be disabled |
| GET | /stores | store.view | Accessible stores only |
| POST | /stores | store.create | Code is immutable **[P8]**. Creates the store's sequence row |
| GET / PATCH | /stores/:id | store.view / store.update | Archive needs `store.archive` and no open sessions |
| GET | /registers?storeId= | store.view | |
| POST / PATCH | /registers, /registers/:id | register.manage | `{ storeId, name }`. Archive needs no open session |
| GET | /users?search=&status=&storeId=&page= | user.view | Store Managers see users of their stores |
| POST | /users | user.create | `{ name, usernameSuffix?, phone?, email?, password, roles: [{ roleId, storeId? }] }` *(roleId since D16)*. Sets `mustChangePassword` |
| GET / PATCH | /users/:id | user.view / user.update | `{ name?, phone?, email? }` |
| PUT | /users/:id/roles | user.assign_role | Replaces all assignments. `ROLE_ESCALATION`, `LAST_OWNER` |
| POST | /users/:id/deactivate, /activate | user.deactivate | Revokes refresh tokens |
| POST | /users/:id/reset-password | user.update | `{ newPassword }`. Sets `mustChangePassword` |
| GET | /roles | user.view | Default + this business's custom roles, with permissions and active-user counts |
| POST | /roles | role.manage | *(D16)* `{ name, description?, storeScoped, permissions[] }`. `ROLE_ESCALATION`, `DUPLICATE` |
| GET | /roles/:id | user.view | One role |
| PATCH | /roles/:id | role.manage | `{ name?, description?, permissions? }`. Default roles: `FORBIDDEN` |
| POST | /roles/:id/deactivate, /activate | role.manage | Deactivate blocked while active employees hold it (`ROLE_IN_USE`) |
| GET / POST | /categories, /brands | product.view / product.create | Small lists, no paging |
| PATCH | /categories/:id, /brands/:id | product.update | `{ name?, status? }` |
| GET | /products?search=&categoryId=&brandId=&status=&page= | product.view | |
| GET / PATCH | /products/:id | product.view / product.update | PATCH doesn't change variants. Archive needs product.archive |
| POST | /products/:id/variants | product.update | |
| PATCH | /variants/:id | product.update | Changing cost needs product.view_cost |
| DELETE | /variants/:id/barcodes/:barcodeId | product.update | Barcodes are not financial records. Audited |
| GET | /variants/search, /variants/lookup | pos.access or product.view | §7.3 |
| POST | /uploads/product-image | product.update | §7.3 |
| GET / POST | /products/import/template, /products/import | product.import | §7.3 |
| GET | /inventory?storeId=&search=&lowStock=&page= | inventory.view | Value at cost only with product.view_cost |
| POST | /inventory/opening, /receipts, /adjustments | see §7.3 | |
| PUT | /inventory/thresholds | inventory.adjust | |
| GET | /inventory/receipts, /receipts/:id | inventory.view | |
| GET | /inventory/movements?storeId=&variantId=&type=&from=&to=&page= | inventory.view | |
| POST | /registers/:id/sessions/open | register.open | §7.3 |
| GET | /sessions/current | register.open | §7.3 |
| GET | /sessions?storeId=&registerId=&userId=&status=&from=&to=&page= | register.view_history | |
| GET | /sessions/:id | register.view_history | Includes summary when closed |
| POST | /sessions/:id/cash-movements, /close, /force-close | see §7.3 | |
| POST | /sales | sale.create | §7.3 |
| GET | /sales?storeId=&from=&to=&cashierId=&customerId=&method=&q=&page= | sale.view | `q` matches number or payment reference. Cashiers see only their own sales |
| GET | /sales/:id | sale.view | The receipt is rendered from this response |
| GET | /payments/reference-check | sale.create | §7.3 |
| GET / POST | /customers | customer.view / customer.create | `search` matches name or phone |
| GET / PATCH | /customers/:id | customer.view / customer.update | GET adds `{ lifetimeSpend, salesCount, lastPurchaseAt }` |
| GET | /customers/:id/sales | customer.view + sale.view | |
| GET | /dashboard | dashboard.view | §7.3 |
| GET | /reports/sales, /inventory, /sessions | report.view (CSV: report.export) | §7.3 |
| GET | /audit-logs?action=&resourceType=&resourceId=&actorId=&from=&to=&page= | audit.view | |

### 7.5 Differences from the PRD §10 endpoint list

PRD §10 says its list is illustrative and the final contracts come from this phase. These differences were approved as **[P1]** and have been written back into PRD §10:

| PRD §10 | This contract | Why |
|---|---|---|
| `POST /stores/:id/archive`, `/products/:id/archive`, `/variants/:id/archive` | `PATCH … { status }` | One pattern for every archivable resource, and restoring a mistakenly archived item comes free |
| `POST /variants/barcodes/generate` | `POST /variants/:id/barcodes` with no `code` | Generated codes always belong to a variant |
| `GET /products/lookup?code=` | `GET /variants/lookup` + `GET /variants/search` | The POS sells variants, not products |
| `GET /sales/:id/receipt` | Removed. Receipt rendered from `GET /sales/:id` | The sale already holds every receipt field |
| — | Added `GET /me`, `POST /auth/change-password`, `PUT /inventory/thresholds`, `POST /inventory/opening`, `GET /payments/reference-check`, `GET /products/import/template`, `POST /uploads/product-image`, `PATCH /payment-methods/:method` | Needed by approved PRD features |

### 7.6 Schema changes found while writing the contracts

Applied to Part 1 §3.2 and §3.3 on 2026-12-02:

1. `User.mustChangePassword Boolean @default(false)` **[P9]**.
2. At most one CASH payment per sale: `CREATE UNIQUE INDEX payment_one_cash_per_sale ON "Payment" ("saleId") WHERE method = 'CASH';` **[P6]**.

---

## 8. Frontend Application Structure (`retailpos-web`)

### 8.1 Rendering model

The web app is a **client-rendered application inside Next.js**. Next.js provides routing, code splitting, fonts and the build. Pages don't fetch data on the server, because the access token lives only in browser memory and the API is the single backend. This keeps one data path (TanStack Query → API) for every screen.

### 8.2 Folder layout

```
src/
  app/
    (auth)/                login, register, forgot-password, reset-password, change-password
    (admin)/               layout: sidebar, top bar, store filter
      dashboard/
      stores/  stores/[id]/            (store detail includes its registers)
      employees/  employees/new/  employees/[id]/
      roles/
      products/  products/new/  products/[id]/  products/import/  products/labels/
      categories/  brands/
      inventory/  inventory/receive/  inventory/adjust/  inventory/opening/
      inventory/receipts/  inventory/receipts/[id]/  inventory/movements/
      customers/  customers/[id]/
      sales/  sales/[id]/
      sessions/  sessions/[id]/
      reports/sales/  reports/inventory/  reports/sessions/
      audit-logs/
      settings/organization/  settings/pos/  settings/payment-methods/
    pos/                   full-screen layout, no sidebar
      page.tsx             register select/open → checkout
      sales/               recent sales of the current session
      close/               blind close
  lib/
    api/client.ts          fetch wrapper: base URL, bearer token, single-flight refresh on 401,
                           error envelope → ApiError
    api/queries/           TanStack Query hooks, one file per resource
    auth/                  AuthProvider (token in memory, /me), can(permission, storeId?)
    format.ts              money ("25,000 MMK"), dates (DD/MM/YYYY via Intl, store timezone)
    zawgyi.ts              detect + convert (myanmar-tools)
  features/
    pos/                   cart reducer, persisted cart, search box, cart panel,
                           payment dialog, receipt, cash movement dialog
    products/  inventory/  employees/  reports/  …   feature components
  components/
    ui/                    shadcn/ui
    data-table.tsx         server-paginated table (TanStack Table)
    money-input.tsx        string-based, digits only, thousands separators
    confirm-dialog.tsx  page-header.tsx  empty-state.tsx  error-state.tsx  permission-gate.tsx
```

### 8.3 Key patterns

- **Auth:** on load, call `POST /auth/refresh`. If it succeeds, load `/me`. Otherwise show login. If `mustChangePassword` is set, only the change-password page is reachable.
- **Permissions in the UI:** navigation and buttons are hidden with `can()`. This is cosmetic only, because the API enforces every rule.
- **Forms:** React Hook Form + `zodResolver` with the schemas from `@zawyehtoo/shared`. API `VALIDATION_ERROR` details are mapped back to form fields.
- **Money:** never parsed to `number`. Display uses the shared pricing module's results and the formatter.
- **Barcode scanning:** the POS search box stays focused. Scanners type into it and send Enter. Enter tries `/variants/lookup` (exact code) first, then falls back to search results.
- **POS cart persistence:** the cart is saved to `localStorage` under `pos.cart.<sessionId>` on every change. When the cashier presses **Complete**, an idempotency key is generated and saved with the cart until the server confirms (Part 1 §1.8).
- **Receipts:** a `Receipt` component rendered into a print-only container, with `@page { size: 80mm auto; margin: 0 }` and `window.print()`.
- **Labels:** barcodes drawn as SVG with JsBarcode on an A4 label-sheet print layout.
- **Fonts:** Noto Sans + Noto Sans Myanmar via `next/font`, so Burmese product names render on screen and in print.
- **Language [P11]:** English strings are written directly in components, with no i18n library. Adding the Burmese UI later will require extracting the strings.
- **Libraries beyond the PRD stack:** `@tanstack/react-table` (shadcn data tables), `recharts` (shadcn charts), `jsbarcode`, `myanmar-tools`, `decimal.js` (via the shared package).

---

## 9. Screen Specifications

### 9.1 Global rules

- **Breakpoints:** admin works from 768 px wide (tablet portrait) with a collapsible sidebar. The POS needs at least 1024 × 600 (tablet landscape or desktop).
- **Touch:** POS controls are at least 44 × 44 px. Quantity uses +/− steppers plus direct entry.
- **States:** every data screen has loading (skeleton), empty (message + primary action), error (message + retry) and success (toast) states.
- **Confirmations:** required for archive, deactivate, force close, stock adjustment, receiving, import commit and session close.
- **Accessibility:** every input has a visible label, focus is visible, everything works by keyboard, and colour is never the only signal (cash differences show a sign and a word: "Short −2,000 MMK").
- **Formatting:** money as `25,000 MMK`. Dates as `DD/MM/YYYY`, times as 24-hour `HH:mm`, in the store's timezone.

### 9.2 POS

**Register select / open** (`/pos`, register.open)
- Shows the registers of the selected store as cards: name, and "Available" or "In use by {name} since {time}".
- Choosing an available register asks for the opening cash, then opens the session.
- If the cashier already has an open session elsewhere, a message shows its register with a button to go there.
- The last used register is preselected (stored in the browser).

**Checkout** (`/pos`, after a session is open)

```
┌───────────────────────────────────────────────────────────────────────┐
│ YGN01 · Register 1 · Aye Aye · ● Online          [Cash in/out] [≡]   │
├──────────────────────────────────────────┬────────────────────────────┤
│ [ Scan or search products…        ] (F2) │ Customer: Walk-in   [F8]   │
│                                          │────────────────────────────│
│  search results / quick grid             │ Item          Qty   Total  │
│  ┌──────┐ ┌──────┐ ┌──────┐              │ Shampoo 400ml [-2+] 9,000  │
│  │ name │ │ name │ │ name │              │   -10%              -900   │
│  │price │ │price │ │price │              │ Rice 1 pyi    [-1+] 3,500  │
│  │stock │ │stock │ │stock │              │                            │
│  └──────┘ └──────┘ └──────┘              │────────────────────────────│
│                                          │ Subtotal          12,500   │
│                                          │ Discount            -900   │
│                                          │ Total         11,600 MMK   │
│                                          │ [Discount]  [  PAY (F9)  ] │
└──────────────────────────────────────────┴────────────────────────────┘
```

- **Adding items:** scan, or type and pick a result. Adding an item already in the cart increases its quantity. Results show price and store stock. Out-of-stock items show "0 in stock" and are still addable when negative stock is allowed.
- **Line actions:** change quantity, line discount (needs `discount.apply`), remove.
- **Cart actions:** cart discount, choose or quick-create a customer (name + phone), clear cart (confirm).
- **Shortcuts:** F2 search, F8 customer, F9 pay, Esc closes dialogs.
- **Top bar:** connection status. When offline, a banner reads "Offline — sales can't be completed. Your cart is saved."

**Payment dialog**
- Shows the total due and the remaining amount.
- Method buttons for enabled methods only.
- Amount field defaults to the remaining amount.
- For cash: a "Tendered" field and quick buttons (Exact, the next 1,000, 5,000, 10,000). Change is shown in large type.
- For digital methods: a reference field, marked required where required. After typing, the reference check runs and shows "⚠ Reference already used on sale YGN01-000231 at 14:05" when there's a match.
- A list of added payments, each removable. **Complete sale** is enabled only when remaining = 0.
- With cash rounding on and cash only, a "Rounding" line appears.

**Checkout outcomes**

| Outcome | UI |
|---|---|
| Success | Receipt preview with **Print** and **New sale**. The cart is cleared |
| `TOTAL_MISMATCH` | Dialog: "Prices changed since this cart was built", old vs new total, **Use new prices** |
| `INSUFFICIENT_STOCK` | Affected lines highlighted with "Only N available" |
| `ARCHIVED_ITEM` | Affected lines marked "No longer for sale" with **Remove** |
| Network error or timeout | "Sale not completed" with **Retry** (same idempotency key). No receipt |
| `SESSION_NOT_OPEN` | "This register was closed" → back to register select. The cart is kept |

**Cash in/out dialog:** type toggle, amount, reason (required), confirm.

**Recent sales** (`/pos/sales`): this session's sales, newest first. Tapping one shows details and **Reprint** (the receipt is marked REPRINT).

**Close register** (`/pos/close`, register.close)
1. Enter counted cash and an optional note. The expected amount is not shown (blind close).
2. Summary: expected, counted, difference ("Over" / "Short" / "Balanced"), cash sales, paid in, paid out, totals by method, sales count. **Print summary** and **Done** (back to register select).

### 9.3 Admin

| Screen | Permission | Content and behaviour |
|---|---|---|
| Dashboard | dashboard.view | Filters: store (accessible stores + "All"), date presets (Today, Last 7 days, Last 30 days, This month, Custom). Cards: net sales, transactions, low-stock count. Bar chart of daily net sales. Tables: sales by store, sales by payment method. Low-stock top 10 linking to Inventory |
| Stores | store.view | List: code, name, status, registers count. Store detail: edit form, registers list (add, rename, archive). Archiving with open sessions shows the blocking sessions |
| Employees | user.view | List: name, login, roles (with stores), status. Filter by store and status |
| New / edit employee | user.create / user.update | Name. Login: username (shown with the org prefix, e.g. `shwe.` + input), phone and/or email (at least one). Temporary password with **Generate**. Role assignments: role + stores (hidden for org-wide roles). Roles the user can't grant are disabled. Detail page: **Reset password**, **Deactivate** (confirm) |
| Roles | user.view | *(D16)* List of default and custom roles (code, name, scope, active users, status). `role.manage`: create/edit a custom role on a permission grid (View/Create/Edit/Delete + Other), activate/deactivate, duplicate. Default roles are read-only |
| Products | product.view | Search; filters category, brand, status. Columns: image, name, variants, SKU (single-variant) or "3 variants", price or price range, status. Actions: **New**, **Import**, **Print labels** (selected rows) |
| Product form | product.create / update | Name, description, category and brand (pick or create inline), unit, image upload, "Track stock" toggle. "Has variants" toggle: off → one price, SKU, cost, barcodes; on → editable table of variant rows. **Generate** barcode button. Inline Zawgyi warning with **Convert**. Cost fields hidden without product.view_cost |
| Import | product.import | Step 1: download template, upload CSV, optional store for opening stock. Step 2: results (valid rows, error table with row, column and message, preview). Step 3: **Import** (confirm) → summary |
| Labels | product.view | Choose variants and copies per variant. A4 sheet layout (3 × 8 labels: name, variant, price, barcode). Print |
| Categories / Brands | product.view | Simple list with inline add, rename and archive |
| Inventory | inventory.view | Store selector, search, "Low stock only". Columns: SKU, product / variant, quantity, threshold (inline edit), status badge, value at cost (if allowed). Actions: **Receive**, **Adjust**, **Opening stock** |
| Receive stock | inventory.receive | Store, supplier name, invoice reference, note. Lines: variant (scan or search), quantity, unit cost (prefilled with current cost), line total. Grand total. Confirm |
| Adjust stock | inventory.adjust | Store, reason, note (required for Other). Lines: variant, current quantity, change (±), new quantity preview. Lines going below zero are flagged when negative stock isn't allowed |
| Opening stock | inventory.adjust | Store, lines: variant, quantity. Variants that already have stock history are rejected with an explanation |
| Stock movements | inventory.view | Filters: store, variant, type, dates. Columns: date and time, type, variant, change (±), balance, reference (links to sale or receipt), user, reason |
| Customers | customer.view | Search name or phone. Detail: contact fields (editable), lifetime spend, number of sales, last purchase, purchase history |
| Sales | sale.view | Filters: dates, store, cashier, payment method, search (number or reference). Columns: number, date and time, store, cashier, customer, items, total, payment methods. Detail: lines with discounts, totals, payments with references, cashier, session link, **Reprint** |
| Sessions | register.view_history | Filters: store, register, cashier, status, dates. Columns: register, cashier, opened, closed, expected, counted, difference. Detail: summary, cash movements, sales. **Force close** on open sessions (register.force_close) |
| Reports | report.view | Tabs: Sales (group by day, store, cashier, product or payment method), Inventory, Sessions. Filters as above. **Export CSV** (report.export) |
| Audit logs | audit.view | Filters: action, resource, user, dates. Rows expand to show changed fields as before → after |
| Settings | settings.update | Organization: name. POS: cash rounding (Off / 50 / 100 Ks), allow negative stock (with an explanation of the risk). Payment methods: on/off toggles and a label for "Other" |

### 9.4 Authentication screens

- **Register:** business name, business code (auto-filled from the name, editable, shown as "used in staff usernames"), your name, email, password, first store name and code.
- **Login:** one "Email, phone or username" field, password, "Forgot password?" (email accounts only; staff are told to ask their manager).
- **Forgot / reset password:** email → confirmation message. The link opens the new-password form.
- **Change password:** current password, new password, confirm. Forced after a temporary password.

---

## 10. Implementation Roadmap

Each milestone ends with the PRD §16 report: features, files, database changes, API changes, tests run, open issues and acceptance criteria status.

| Weeks | Milestone | Scope | Exit criteria |
|---|---|---|---|
| 1–2 | **M1 Foundation** | Both repos, CI (lint, typecheck, tests, build), Docker images, `@zawyehtoo/shared` publishing. Prisma schema, migrations, seed. Auth, `/me`, tenant context, scoped Prisma client, cross-tenant test harness, error envelope, audit service. Organizations, settings, payment methods, stores, registers, users, roles. Web: auth screens, admin shell, stores, employees, settings | An owner signs up, creates a second store and a cashier. The cashier logs in and is forced to change password. Deactivation blocks the next request. Every M1 endpoint passes the cross-tenant test |
| 3 | **M2 Catalog** | Categories, brands, products, variants, barcodes (incl. generation), image upload, search and lookup, Zawgyi checks, CSV import, labels | A 5,000-row CSV validates and commits in under 30 s. Duplicate SKUs and barcodes are rejected. Labels scan correctly on a real scanner |
| 4 | **M3 Inventory** | InventoryLedger, opening stock, receiving (with cost update), adjustments, thresholds, inventory list, movements | The ledger invariant (quantity = Σ movements) holds after a randomized sequence of operations. Negative-stock rule enforced under concurrency |
| 5–6 | **M4 Registers and POS** | Sessions, cash movements, blind close, force close. Pricing module with table tests. Checkout, reference check, sales numbering. POS UI: search, cart, discounts, payment, receipt printing, cart persistence, offline states | All concurrency tests in §11.3 pass. A full sale with split cash + KBZPay works on a tablet and prints on an 80 mm printer. Session summary matches the PRD §5.5 formula |
| 7 | **M5 Sales and customers** | Sales list and detail, reprint, customers with stats and history | Cashiers see only their own sales. Snapshot values stay unchanged after the product is edited |
| 8 | **M6 Dashboard and reports** | Dashboard, sales / inventory / session reports, CSV export | Report totals reconcile with the sales list for the same filters. CSV opens correctly in Excel with Burmese text |
| 9–10 | **M7 Hardening and pilot** | Security review, dependency audit, ZAP baseline scan, checkout load test, backup restore drill, AWS deployment, alarms, pilot onboarding and fixes | Load target met (§11.5). Restore from a point-in-time backup succeeds. Two pilot shops trade for at least 3 days |

**Critical path:** M1 tenancy → M2 catalog → M3 ledger → M4 checkout. Dashboard and reports (M6) can start early against seeded data if a second developer is available.

**Schedule risks:** publishing overhead between the two repos (mitigated by automating `@zawyehtoo/shared` releases in M1), POS usability iterations, and pilot feedback arriving late in the schedule.

---

## 11. Testing Strategy

### 11.1 Tools [P10]

| Layer | Tool | Where |
|---|---|---|
| Unit and integration (API + shared package) | Jest (NestJS default) + Supertest | `retailpos-api` |
| Unit (web) | Vitest + Testing Library | `retailpos-web` |
| End to end | Playwright | `retailpos-web`, against the Docker Compose stack |
| Load | k6 | `retailpos-api/test/load` |
| Database | Real PostgreSQL 16 (CI service container). No mocks of Prisma | |

Test data comes from plain factory functions (`createOrg()`, `createStore(org)`, `createVariant(org, { stock })`). Every test creates its own organizations, so tests never share state and need no cleanup.

### 11.2 What gets tested

| Area | Tests |
|---|---|
| Pricing module | Table-driven cases: % and fixed line discounts, cart discount allocation with residual, half-up rounding, cash rounding to 50/100, single and many lines, zero-value edge cases. A randomized check over 10,000 generated carts asserts Σ allocations = cart discount and no negative line totals. 100% branch coverage required |
| Every endpoint | Happy path, `VALIDATION_ERROR`, `FORBIDDEN`, and **cross-tenant 404**. The cross-tenant case is generated from one table listing every endpoint and how to create its resource, so a new endpoint can't skip it |
| Business rules | At least one test per BR in PRD §7, listed in a traceability table in the test README |
| Auth | Lockout after 5 failures, refresh rotation and reuse detection, deactivation takes effect on the next request, `mustChangePassword` gate, reset tokens single-use and expiring |
| Store scoping | A Store Manager of store A gets `STORE_ACCESS_DENIED` / filtered lists for store B |
| Import | Template round-trip, grouping into variants, duplicate detection, all-or-nothing commit, Zawgyi rows rejected |
| Migrations | Migrations apply to an empty database. The hand-written indexes and constraints exist (queried from `pg_indexes` / `pg_constraint`) |
| Web | Cart reducer, payment dialog logic (remaining, change, completion rules), money input, permission gating |

### 11.3 Concurrency tests (API, real PostgreSQL)

1. 20 parallel checkouts for the last unit → exactly one succeeds, stock = 0, one `SALE` movement.
2. The same idempotency key sent 5 times in parallel → one sale, all five responses return it.
3. Checkout and session close at the same moment → either the sale completes and is in the close summary, or it fails with `SESSION_NOT_OPEN`. Never a sale on a closed session.
4. Two users opening the same register at once → one session.
5. 50 parallel sales in one store → numbers 1–50 with no gaps or duplicates.
6. Parallel adjustments and sales on one variant → final quantity = Σ movements.

### 11.4 End-to-end smoke flow (Playwright, every merge to main)

Sign up → create a store → create a cashier → create a product → receive stock → cashier logs in and changes password → opens a register → sells with cash, then with a cash + KBZPay split → closes the register → the owner sees both sales on the dashboard and in the sales report.

### 11.5 Load and security (M7)

- **Load:** k6 checkout script with realistic carts. Target **50 checkouts per second with p95 under 1 s**, and read endpoints p95 under 500 ms (PRD §11), on the pilot hosting setup. The PRD's load assumption (500 stores × 2,000 sales a day) averages about 23 checkouts per second over a 12-hour trading day, so 50/s allows roughly 2× for busy hours. The PRD sets no checkout target, so this one is proposed.
- **Security:** `pnpm audit` in CI, OWASP ZAP baseline scan against staging, and a manual review of auth, token handling, store scoping and file upload.

### 11.6 CI gates

Every pull request must pass lint, `tsc --noEmit` (strict), unit and integration tests (with PostgreSQL) and a production build. There's no global coverage percentage, except the 100% branch requirement on the pricing module, because a global number rewards trivial tests.

### 11.7 Acceptance

Before each milestone report, the PRD acceptance criteria for that milestone are checked one by one and reported as pass/fail. The owner runs a manual walkthrough of each milestone on a tablet before it's accepted.

---

## 12. Decisions Requiring Your Approval

**Outcome (2026-12-02): all approved as recommended.**

| # | Decision | Recommendation |
|---|---|---|
| P1 | Endpoint changes from PRD §10 | Accept the differences in §7.5 (`PATCH status` for archiving, variant-based lookup, receipt from the sale, added endpoints) and update PRD §10 to match |
| P2 | Blank SKUs | The API generates an 8-character SKU unique in the organization, so shops can create products with only a barcode |
| P3 | Internal barcodes | EAN-13 starting with `20` (the GS1 in-store range). Prefixes `21`–`29` stay free for future weighted barcodes |
| P4 | Product images | Stored under a public-read S3 prefix. Product photos aren't sensitive, and public URLs cache well |
| P5 | Pagination | Page-based (`page`, `pageSize` ≤ 200), because admin tables show page numbers |
| P6 | Cart rules | Each variant appears at most once per sale. At most one cash payment per sale |
| P7 | Opening stock | Allowed once per store and variant, before any other movement. Later corrections use adjustments |
| P8 | Store code | Immutable after creation, because it appears in transaction numbers |
| P9 | Temporary passwords | Staff must change a password set by an admin before doing anything else. Adds `User.mustChangePassword` |
| P10 | Test tooling and load target | Jest (API), Vitest (web), Playwright, k6. Checkout target 50/s with p95 < 1 s |
| P11 | Language | English strings without an i18n library. The Burmese UI will need a string-extraction pass later |
| P12 | CSV | `csv-parse` for import. Exports in UTF-8 with BOM for Excel |
| P13 | Receiving date | Receipts use server time. No backdating, consistent with D14 |
| P14 | Duplicate payment references | A separate check endpoint, so the warning shows **before** the sale completes |
