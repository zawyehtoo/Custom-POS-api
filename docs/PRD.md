# RetailPOS – Product Requirements Document

**Version:** 1.1
**Supersedes:** v1.0 (`docs/archive/PRD-v1.0.md`)
**Status:** Approved by owner on 2026-12-02. Source of truth
**Product type:** Multi-tenant retail POS SaaS
**Target market:** Myanmar
**Platform:** Web
**Currency:** MMK
**Offline support:** Future release (first post-MVP priority)

---

## 0. Changes from v1.0

This version applies decisions D1–D14 from `docs/PRD-REVIEW.md`, approved 2026-12-02. It also adopts the review's recommended defaults for the non-blocking items (§6 of the review, M13–M30). Those defaults are marked **[default]** in the text so they can be challenged at sign-off.

| Decision | Summary | Sections changed |
|---|---|---|
| D1 | Global `User` + `OrganizationMember`. One org per user in the MVP UI | 3, 4, 5.1, 9 |
| D2 | Every product has ≥1 variant. SKU, barcodes, price and cost on the variant. `StoreProduct` removed. `trackInventory` flag | 3, 5.3, 9 |
| D3 | Six fixed default roles, org-wide or per-store assignment. Permission list completed. `refund.approve` and `inventory.transfer` removed | 4 |
| D4 | Whole-kyat rounding, half-up, per line. Optional cash rounding, default off | 6, 8 |
| D5 | Ad-hoc line and cart discounts. **No price override in MVP** | 5.4, 8 |
| D6 | ~~Void and refund definitions~~ Superseded by D15 | — |
| D7 | Register session ownership, blind close, force close, expected-cash formula | 5.5 |
| D8 | ~~Org tax mode, one rate per product~~ Superseded by D15 | — |
| D9 | Staff log in with username or phone. Admin-created accounts | 5.1 |
| D10 | App-level tenant scoping + composite FKs + cross-tenant tests. RLS post-MVP | 9, 11, 15 |
| D11 | Negative stock: org setting, default prohibit | 5.6, 5.12 |
| D12 | MVP scope simplified / deferred / added per the review | 5.x, 13, 14 |
| D13 | Credit sales out of MVP | 14 |
| D14 | Cart persistence + idempotent retry + paper fallback. No backdated entry | 11.1 |
| D15 | **Tax, sale voids and refunds moved to a future release** (owner decision, 2026-12-02) | 3, 4, 5.x, 6, 7, 8, 9, 10, 12, 13, 14, 15 |
| D16 | **Custom roles added to the MVP** (owner decision, 2026-12-03, after sign-off): businesses create their own roles from a permission grid; the six defaults stay read-only | 4, 10, 12, 13, 14 |
| T8 | Session open/close are idempotent without a stored key (Technical Plan T8, approved 2026-12-02, after sign-off) | 10 |
| P1–P14 | Technical Plan Part 2 decisions (approved 2026-12-02): final endpoint list and conventions, generated SKUs, EAN-13 internal barcodes, one-variant-per-line and one-cash-payment rules, opening stock once, immutable store code, forced change of temporary passwords, server-dated receipts, reference warning before completion | 5.1, 5.3, 5.4, 5.6, 5.9, 5.12, 10 |

Sections not listed are unchanged from v1.0 apart from cross-references.

---

## 1. Product Vision

Build a modern, scalable, web-based retail Point of Sale system that enables businesses to manage multiple branches, sales, products, inventory, customers, employees, payments and business performance through one centralized platform.

The system must support multiple independent organizations (tenants), with each organization able to operate multiple stores and registers.

### Target businesses

- Mini-marts and convenience stores
- Clothing and fashion shops
- Electronics shops
- Cosmetics shops
- General merchandise retailers

### Primary objectives

1. Simplify retail checkout.
2. Maintain accurate inventory across multiple branches.
3. Centralize business management.
4. Provide reliable sales and financial reporting.
5. Control employee access and permissions.
6. Provide a foundation for a future commercial SaaS product.

## 2. Technology Stack

### Frontend
- Next.js
- React
- TypeScript
- Tailwind CSS
- shadcn/ui
- TanStack Query
- React Hook Form
- Zod

### Backend
- NestJS
- TypeScript
- REST API
- JWT authentication
- Role-based access control
- DTO validation

### Database
- PostgreSQL
- Prisma ORM

### Infrastructure
- Docker
- AWS (future or production deployment)
- S3 for uploaded files
- AWS SES for transactional email (owner password reset)
- CloudWatch for monitoring

### Engineering principles

- Strict TypeScript. Avoid `any`.
- Modular architecture.
- Reusable components.
- Separation of business logic and presentation.
- Database transactions for critical operations.
- Consistent API conventions.
- Proper error handling.
- Automated testing.
- Secure multi-tenant architecture.
- **Money is never a JavaScript `number`.** Use `Decimal` in the backend and decimal strings in the API.
- **One pricing module** owns all monetary formulas and rounding (§8).

## 3. Product Architecture

The system must support the following hierarchy:

```
User (global identity)
  └─ OrganizationMember ─► Organization
                             ├─ Roles / Permissions
                             ├─ Settings (rounding, negative stock, payment methods)
                             ├─ Categories, Brands
                             ├─ Products
                             │    └─ ProductVariants (SKU, barcodes, price, cost)
                             ├─ Customers
                             └─ Stores
                                  ├─ Registers
                                  │    └─ Register Sessions
                                  │         └─ Cash Movements
                                  ├─ Inventory (per variant)
                                  │    └─ Stock Movements
                                  ├─ Inventory Receipts
                                  └─ Sales
                                       ├─ Sale Items
                                       └─ Payments
```

An organization represents an independent business.

A store represents a branch within that business.

A register represents an individual checkout terminal.

A user represents a person. A user accesses an organization through an organization membership. **In the MVP each user belongs to exactly one organization.** The data model allows more for the future.

Products, categories, brands and customers are **organization-level** and shared by all stores. Inventory, registers, sessions and sales are **store-level**.

Every tenant-owned record must be scoped to the correct organization.

## 4. User Roles and Permissions

### 4.1 Roles

The MVP ships six **default roles**, stored as data (Role, Permission, RolePermission). They are the same for every business and **read-only**.

**Custom roles (D16).** A user with `role.manage` can create roles for their own business:
- name (unique in the business), optional description, scope (organization-wide or per store, fixed after creation) and any set of permissions from §4.2;
- a per-business code shown as `RID-0001`, `RID-0002`…;
- edit name, description and permissions at any time. Changes apply to everyone holding the role on their next request;
- activate/deactivate. A role can't be deactivated while active employees hold it. Inactive roles can't be assigned and grant nothing;
- **Duplicate** any role (including a default) to start from its permissions.

Custom roles are never deleted (they are referenced by audit history).

| Role | Scope |
|---|---|
| Organization Owner | Organization-wide |
| Organization Admin | Organization-wide |
| Store Manager | Assigned stores |
| Cashier | Assigned stores |
| Inventory Staff | Assigned stores |
| Accountant | Organization-wide |

A role assignment (`UserRole`) has an optional store. An assignment with no store applies to **all stores in the organization, including stores created later**. An assignment with a store applies only to that store.

### 4.2 Permissions

| Group | Permissions |
|---|---|
| Dashboard | `dashboard.view` |
| Organization | `organization.view`, `organization.update`, `settings.update` |
| Stores | `store.create`, `store.view`, `store.update`, `store.archive` |
| Users | `user.view`, `user.create`, `user.update`, `user.deactivate`, `user.assign_role`, `role.manage` |
| Products | `product.view`, `product.create`, `product.update`, `product.archive`, `product.view_cost`, `product.import` |
| Inventory | `inventory.view`, `inventory.adjust`, `inventory.receive` |
| Registers | `register.manage`, `register.open`, `register.close`, `register.force_close`, `register.view_history`, `cash.movement` |
| POS / sales | `pos.access`, `sale.create`, `sale.view`, `discount.apply` |
| Customers | `customer.view`, `customer.create`, `customer.update` |
| Reports | `report.view`, `report.export` |
| Audit | `audit.view` |

Removed from v1.0: `product.delete` and `store.delete` (now `*.archive`), `inventory.transfer` (transfers are a future feature), and `sale.void`, `refund.create` and `refund.approve` (voids and refunds are a future feature).

### 4.3 Default role → permission matrix

O = Owner · A = Org Admin · M = Store Manager · C = Cashier · I = Inventory Staff · Acc = Accountant

| Permission | O | A | M | C | I | Acc |
|---|---|---|---|---|---|---|
| dashboard.view | ✓ | ✓ | ✓ | | ✓ | ✓ |
| organization.view | ✓ | ✓ | | | | ✓ |
| organization.update, settings.update | ✓ | ✓ | | | | |
| store.create, store.archive | ✓ | ✓ | | | | |
| store.view | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| store.update | ✓ | ✓ | ✓ | | | |
| user.view, user.create, user.update, user.deactivate | ✓ | ✓ | ✓¹ | | | |
| user.assign_role, role.manage | ✓ | ✓² | | | | |
| product.view | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| product.create, product.update, product.archive, product.import | ✓ | ✓ | ✓ | | ✓ | |
| product.view_cost | ✓ | ✓ | ✓ | | ✓ | ✓ |
| inventory.view | ✓ | ✓ | ✓ | ✓³ | ✓ | ✓ |
| inventory.adjust, inventory.receive | ✓ | ✓ | ✓ | | ✓ | |
| register.manage | ✓ | ✓ | ✓ | | | |
| pos.access, sale.create | ✓ | ✓ | ✓ | ✓ | | |
| discount.apply | ✓ | ✓ | ✓ | ✓ | | |
| register.open, register.close, cash.movement | ✓ | ✓ | ✓ | ✓ | | |
| register.force_close | ✓ | ✓ | ✓ | | | |
| register.view_history | ✓ | ✓ | ✓ | | | ✓⁴ |
| sale.view | ✓ | ✓ | ✓ | ✓⁵ | | ✓ |
| customer.view | ✓ | ✓ | ✓ | ✓ | | ✓ |
| customer.create, customer.update | ✓ | ✓ | ✓ | ✓ | | |
| report.view, report.export | ✓ | ✓ | ✓ | | | ✓ |
| audit.view | ✓ | ✓ | | | | ✓ |

¹ A Store Manager can only manage Cashier and Inventory Staff users within their assigned stores.
² An Admin can't assign, remove or modify the Owner role.
³ Stock quantities only. No cost data.
⁴ Read-only.
⁵ Own sales only.

### 4.4 Authorization rules

- All authorization must be enforced by the backend.
- Permissions are loaded per request (briefly cached), not embedded in the JWT, so changes and deactivations take effect immediately.
- A user can't grant a role that contains permissions they don't hold.
- A user can't create or edit a custom role so it contains a permission they don't hold organization-wide.
- Only default Owner role holders are Owners. A custom role can never make someone an Owner.
- Users without `user.assign_role` (e.g. Store Managers) can still only grant Cashier and Inventory Staff.
- An organization must always have at least one active Owner. Owners can't be deactivated or demoted by Admins.
- Cost price and margin data are returned only to users with `product.view_cost`.

## 5. Functional Requirements

### 5.1 Authentication and onboarding

- Owner registration (email + password) and organization creation.
- First store creation during onboarding.
- Login and logout. Owners and admins log in with **email**. Staff log in with **username or phone number**.
- Owner/admin **creates staff accounts directly** (name, username or phone, optional email, temporary password, role, stores). Staff must change a password set by an admin before they can do anything else. Email invitations are a future feature.
- Password reset: owners and admins with an email address reset by email link (SES). Staff passwords are reset by an admin or manager with `user.update`.
- Employee management, role and store assignment.
- Account activation and deactivation.

Session handling:
- Short-lived access JWT (≈15 min) carrying `userId` and `orgId`.
- Rotating refresh token in an httpOnly, Secure, SameSite cookie, stored hashed server-side and revocable.
- Deactivation revokes all refresh tokens. Every request checks that the user and membership are active.
- Login and password reset are rate-limited. Repeated failures lock the account temporarily. All of these events are audited.

Acceptance criteria:
- Owner can create an organization and receives the Owner role.
- An organization can create multiple stores.
- Users cannot access unauthorized organizations or stores.
- Deactivated users cannot authenticate, and their existing sessions stop working on the next request.
- Staff accounts can be created without an email address.

### 5.2 Dashboard

- Today's net sales and transaction count.
- Low-stock variants (at or below threshold).
- Sales by store.
- Sales by payment method.
- One sales-over-time chart (daily points) for a selected date range.

Acceptance criteria:
- Display data only for authorized organizations and stores.
- Allow filtering by store and date range.
- Use the metric definitions in §5.10.

### 5.3 Product Management

Product attributes (shared by all variants):
- Name
- Description
- Category (flat list)
- Brand (simple list)
- Unit (display label, e.g. "pcs", "box")
- Image
- `trackInventory` (default true. False for services such as alterations or gift wrapping)
- Active / archived status

Variant attributes:
- Variant name (e.g. "Red / M". A product without real variants has one **default variant** with no name shown)
- SKU
- One or more barcodes
- Selling price
- Cost price
- Active / archived status

Features:
- Create, update and archive products and variants.
- Category and brand management.
- Variants as a free-form list. An option-matrix generator (Size × Colour) is a future feature.
- Barcode management, including **auto-generating an internal barcode** for variants without one. Internal barcodes are EAN-13 starting with `20` (the GS1 in-store range). Prefixes `21`–`29` are reserved for future weighted barcodes.
- **Printable barcode label sheet** for selected variants (browser print).
- **CSV import** of products and variants, including optional opening stock per store. The import validates every row and reports row-level errors before committing anything. Valid files are committed in one transaction.
- Product search and filtering by name, SKU, barcode, category and brand.
- Product image upload (S3).

Acceptance criteria:
- Every product has at least one variant.
- SKU is unique within an organization. If the SKU is left blank, the system generates one.
- Each barcode is unique within an organization.
- Products are sold at a single organization-wide price in all stores.
- Stock is maintained separately per store and variant.
- Archived products and variants cannot be added to new transactions.
- Product and variant names are stored as Unicode. Zawgyi-encoded input is detected and converted (or the user is warned) before saving.
- Cost price is hidden from users without `product.view_cost`.

### 5.4 POS Checkout

Features:
- Register selection and session start (§5.5).
- Product search by name, SKU and barcode. Barcode scanners act as keyboard input.
- Shopping cart with quantity changes and item removal.
- **Line discounts and a cart discount**, each as a percentage or a fixed amount, requiring `discount.apply`. There are no pre-defined promotions.
- Customer selection (optional. Guest checkout supported).
- Subtotal, discount and total display. Sales carry no tax in the MVP.
- Payment entry with **split payments**.
- Cash payments record **tendered amount and change**.
- Checkout confirmation.
- Receipt generation and printing.
- Recent sales for the current session.
- In-progress cart persisted locally so a reload, outage or power cut doesn't lose it.

Price override (changing an item's unit price at the till) is **not** part of the MVP.

Acceptance criteria:
- Cashier must have access to the selected store.
- Cashier must have their own open register session (BR-015).
- Product can be added through barcode, SKU or name.
- The backend calculates the authoritative totals using §8.
- The client sends the total it displayed (`expectedTotal`). If the backend total differs (for example a price changed mid-cart), checkout is rejected with `TOTAL_MISMATCH` and the fresh totals, and the cashier must confirm again.
- Inventory availability is checked during checkout (§5.6).
- Applied payment amounts must sum exactly to the sale total. Only cash payments may have change, and change can't exceed the cash tendered.
- Each variant appears at most once per sale (adding it again increases the quantity). A sale has at most one cash payment.
- Checkout requires an idempotency key. Retrying with the same key returns the original sale and never creates a second one.
- Sale, payments, inventory updates, stock movements, transaction number and audit log are written in one database transaction.
- A completed sale cannot be edited.
- The receipt is generated only after the transaction commits.
- The POS shows a clear "not completed" state when the request fails, and retries with the same idempotency key.

Transaction numbers **[default]**:
- Per-store sequence: `{STORE_CODE}-{000001}`.
- Allocated inside the checkout transaction, so numbers are gapless.

Receipt **[default]**:
- 80mm thermal layout (58mm optional) printed through the browser print dialog.
- Contents: store name, address, phone, receipt header and footer text, transaction number, date and time in store timezone, cashier, register, line items with discounts, cart discount, total, payments with references, cash tendered and change, customer (if any).
- Uses a Unicode font that renders Burmese.
- Reprints are marked "REPRINT".

### 5.5 Register Management

- Create, rename and archive registers per store (`register.manage`).
- Open a session by selecting a register and recording the opening cash. The browser remembers the last register used.
- View the current session.
- Record cash paid in and paid out, each with a required reason. Movements are recorded immediately and need no approval.
- Close the session with a **blind count**: the cashier enters counted cash first, then the system shows expected cash and the difference.
- **Force close** by a manager (`register.force_close`) for sessions left open. The manager enters the counted cash, and the action is audited.
- View register and session history.

Session rules:
- A session belongs to the user who opened it. **Only that user can sell on it.** A shift change means closing and reopening.
- One open session per register.
- One open session per user.

Expected cash:

```
expectedCash = openingCash
             + Σ cash applied to sales completed in this session   (tendered − change)
             + Σ paid-in movements
             − Σ paid-out movements
difference   = countedCash − expectedCash
```

Acceptance criteria:
- At most one open session per register and per user (enforced by the database).
- Opening and closing cash must be recorded.
- Expected cash and difference are calculated by the formula above.
- Checkout and session close can't interleave. A sale either completes before the close or is rejected.
- Closed sessions cannot be edited.

### 5.6 Inventory Management

- Stock overview by store and variant.
- Automatic stock deduction on sale.
- Manual stock adjustment with a reason code: damaged, expired, lost/theft, count correction, other (note required).
- Stock receiving: store, supplier name (free text), reference/invoice number, lines (variant, quantity, unit cost), received by, date. **Receiving updates the variant's cost price to the last received unit cost.** Receipts are dated with the server time; backdating isn't supported.
- Opening stock (manual or via CSV import). Recorded once per store and variant, before any other movement. Later corrections use adjustments.
- Low-stock threshold per store and variant.
- Stock movement history.

Stock movement types: `OPENING`, `RECEIVE`, `SALE`, `ADJUSTMENT_IN`, `ADJUSTMENT_OUT`.

Each movement records: store, variant, type, signed quantity, resulting balance, unit cost, reference (sale, receipt or adjustment), reason, actor and timestamp.

Acceptance criteria:
- Stock is tracked per store and variant, for variants whose product has `trackInventory = true`.
- Every stock change creates a movement record.
- Movements are append-only. Corrections are new movements.
- For every store and variant, the stock quantity equals the sum of its movements.
- Negative stock is prohibited unless the organization enables it (§5.12).
- Completed sales decrease stock.
- Inventory updates are atomic and safe under concurrent checkouts (§11).
- Quantities are whole numbers in the MVP. The database stores `NUMERIC(12,3)` so fractional units can be enabled later.

### 5.7 Sales Management

- Sales history with search by transaction number, date, store, cashier, customer and payment reference.
- Sale details.
- Receipt reprint.

Sale voids and refunds are a future feature (§14). In the MVP a completed sale cannot be reversed in the system.

Acceptance criteria:
- Every sale has a unique transaction number.
- Sale items preserve historical product, pricing, cost and discount information.

### 5.8 Customer Management

- Create, update and search customers (organization-level, shared by stores).
- Fields: name, phone, optional email, optional address, note.
- Phone is unique within the organization when supplied.
- View purchase history.
- View lifetime spending.

Guest checkout must be supported.

### 5.9 Payments

MVP payment methods:

- Cash
- KBZPay
- WavePay
- AYA Pay
- MMQR
- Bank Transfer
- MPU
- Card
- Other

Each organization can enable or disable methods and rename "Other".

The MVP records payment methods and references. There is no automatic integration with payment providers.

Verification rules:
- The cashier must confirm receipt of digital payments in the merchant app or terminal before completing the sale. A customer's screenshot is not proof of payment.
- A payment **reference is required** for KBZPay, WavePay, AYA Pay, MMQR and Bank Transfer, and optional for MPU, Card and Other.
- If a reference has already been used in the same organization, the cashier sees a warning (not a block) before the sale is completed.

### 5.10 Reports

- Daily sales report.
- Sales by store.
- Sales by cashier.
- Sales by product/variant.
- Sales by payment method.
- Inventory report (stock on hand, low stock. Value at cost for users with `product.view_cost`).
- Register session report (expected, counted, difference).
- CSV export (`report.export`).

Metric definitions:
- **Gross sales** = Σ line gross (quantity × unit price) of completed sales.
- **Discounts** = Σ line and cart discounts.
- **Net sales** = gross sales − discounts.
- **Business day** = calendar day in the store's timezone, by sale timestamp.

Reports must respect organization and store permissions.

### 5.11 Audit Logs

Record:
- Authentication events (login, logout, failed login, lockout, password reset).
- Product and variant changes.
- Price and cost changes.
- Stock adjustments and receiving.
- User, role and permission changes, and deactivations.
- Register opening, closing, force closing and cash movements.
- Organization settings changes.
- Product imports.

Record actor, organization, store when applicable, action, resource, timestamp and relevant before/after information.

Audit logs are append-only, written in the same transaction as the audited action, and never deleted in the MVP. They are visible to users with `audit.view`.

### 5.12 Organization Settings

| Setting | Values | Default |
|---|---|---|
| Currency | MMK (fixed in MVP) | MMK |
| Currency precision | Decimal places for stored amounts | 0 |
| Cash rounding | Off / nearest 50 Ks / nearest 100 Ks | Off |
| Allow negative stock | Yes / No | No |
| Payment methods | Enabled methods, label for "Other" | All enabled |

Store-level settings: code (can't be changed after creation, because it appears in transaction numbers), address, phone, timezone (default Asia/Yangon), receipt header and footer.

## 6. Myanmar Localization

Default settings:
- Currency: MMK
- Currency code: MMK
- Timezone: Asia/Yangon
- Language: English
- Future language: Myanmar (Burmese)
- Date format: DD/MM/YYYY
- Currency formatting: 25,000 MMK

Payment methods should include local cash and digital payment options.

Text:
- All text is stored as Unicode.
- Zawgyi input in name fields is detected and converted, or the user is warned.
- Receipts and labels use a font that renders Burmese.

Money:
- Stored amounts are rounded to whole kyat (currency precision 0), half-up.
- Optional cash rounding to the nearest 50 or 100 Ks, recorded separately on the sale (§8.4).

Tax:
- Not part of the MVP. Sales are recorded without tax.
- Tax is a future feature (§14). When it is built, it must not hardcode a universal commercial tax rate, must support configurable rates and tax-inclusive/exclusive pricing (see PRD-REVIEW D8 for the proposed model), and must be verified with a Myanmar tax professional.

## 7. Business Rules

BR-001: Every tenant-owned record must belong to an organization.

BR-002: Every store must belong to one organization.

BR-003: Every register must belong to one store.

BR-004: Users can only access authorized organizations and stores.

BR-005: SKU must be unique within an organization.

BR-006: Inventory must be tracked per store and product variant.

BR-007: Stock is deducted only after successful checkout.

BR-008: Checkout must use a database transaction.

BR-009: Completed sales cannot be directly edited.

BR-010: *Deferred with refunds (future).*

BR-011: *Deferred with refunds (future).*

BR-012: Every inventory change creates a stock movement.

BR-013: Sensitive actions must be audited.

BR-014: Applied payment amounts must equal the sale total. Only cash may have change.

BR-015: Cashiers must sell on their own open register session.

BR-016: Historical sales must preserve their original prices, costs and discounts.

BR-017: Archived products and variants cannot be added to new sales.

BR-018: Store timezone must be respected. Currency is MMK and is stored on the organization and on each sale.

BR-019: Checkout, cash movement and session open/close requests must be idempotent.

BR-020: Cross-tenant data access must be prevented. Requests for another organization's resources return 404.

BR-021: Every product has at least one variant. SKU, barcodes, price and cost belong to the variant.

BR-022: *Deferred with voids (future).*

BR-023: *Deferred with refunds (future).*

BR-024: At most one open session per register and per user.

BR-025: All monetary calculations follow §8 and are performed only by the pricing module.

BR-026: Checkout is rejected if the client's expected total differs from the server total.

BR-027: Stock movements are append-only, and stock quantity equals the sum of movements.

BR-028: Negative stock is prohibited unless the organization enables it.

BR-029: Users cannot grant permissions they don't hold. An organization always has at least one active Owner.

BR-030: Sales, sale items, payments, stock movements and audit logs are never updated or hard-deleted after completion.

## 8. Checkout Calculation

All arithmetic uses `Decimal`. `round()` means round half-up to the organization's currency precision (default 0 = whole kyat).

### 8.1 Per line

```
gross_i        = qty_i × unitPrice_i
lineDiscount_i = round(gross_i × pct)      (percentage)
               | fixed amount ≤ gross_i     (fixed)
afterLine_i    = gross_i − lineDiscount_i
```

### 8.2 Cart discount allocation

```
cartDiscount = round(Σ afterLine × pct) | fixed amount ≤ Σ afterLine
alloc_i      = round(cartDiscount × afterLine_i / Σ afterLine)
residual     = cartDiscount − Σ alloc_i, added to the line with the largest afterLine
net_i        = afterLine_i − alloc_i
```

The per-line allocation is stored on each sale item so that per-product reports, and future refunds of MVP sales, use exact amounts.

### 8.3 Sale totals

```
lineTotal_i = net_i
subtotal    = Σ gross_i
discount    = Σ lineDiscount_i + cartDiscount
total       = Σ lineTotal_i + roundingAdjustment
```

`roundingAdjustment` is non-zero only when cash rounding is enabled and the sale is paid entirely in cash. It rounds the total to the nearest increment (50 or 100 Ks), half-up, and is stored separately on the sale.

No tax is calculated in the MVP.

### 8.4 Rules

- Never use frontend-calculated totals as authoritative financial values. The frontend may run the same pricing module for display only.
- Use PostgreSQL `NUMERIC(18,2)` columns for money.
- Money is sent in the API as decimal strings.

## 9. Database Entities

Required entities:

- Organization (including `status`: active/suspended, and settings)
- User (global identity)
- OrganizationMember
- Role
- Permission
- RolePermission
- UserRole (optional `storeId`)
- RefreshToken
- Store
- StoreSequence (transaction number counters)
- Register
- RegisterSession
- CashMovement
- Category
- Brand
- Product
- ProductVariant
- ProductBarcode
- Inventory (store × variant: quantity, low-stock threshold)
- StockMovement
- InventoryReceipt
- InventoryReceiptItem
- Customer
- PaymentMethodSetting
- Sale
- SaleItem
- Payment
- AuditLog

Removed from v1.0: `StoreProduct` (single organization-wide price), `Supplier` (free-text supplier name on receipts), `Discount` (discounts are ad-hoc and stored on the sale and sale items), `TaxRate` (tax is future) and `Refund`/`RefundItem` (refunds are future). These come back with future features.

Snapshots:
- `SaleItem`: product name, variant name, SKU, barcode, category name, unit price, unit cost, quantity, line discount, allocated cart discount, line total.
- `Sale`: store name and code, register name, cashier name, customer name and phone, currency, rounding adjustment, idempotency key, optional note.

Database requirements:

- Use UUID identifiers.
- Include createdAt and updatedAt where applicable. Use `timestamptz`.
- Use organization-scoped unique constraints.
- Use foreign keys, with **composite `(id, organizationId)` foreign keys** on tenant-owned relations so the database rejects cross-tenant references.
- Unique `(organizationId, idempotencyKey)` on sales.
- Partial unique indexes for "one open session per register" and "one open session per user" (raw SQL in migrations where Prisma can't express them).
- Add indexes for common searches, including `(organizationId, storeId, createdAt)` on sales.
- Preserve historical sale snapshots.
- Use row locking or conditional updates for inventory and session operations (§11).
- No hard deletes for business and financial records. Use archive or status fields.

## 10. API Design

Base URL: `/api/v1`

Conventions:
- JSON. Money as decimal strings. Timestamps in ISO 8601 UTC.
- `Idempotency-Key` header required on checkout and cash movements. Session open and close are idempotent without a key: repeating them returns the existing open session or the already-closed session.
- Page-based pagination (`page`, `pageSize` up to 200) on all list endpoints.
- Archiving and restoring use `PATCH { status: "ARCHIVED" | "ACTIVE" }` on stores, registers, products, variants, categories and brands.
- A consistent error envelope: `{ error: { code, message, details } }`.
- Resources of another organization return 404.

The endpoints below are the MVP scope. Full request/response contracts and error codes are in `docs/TECHNICAL-PLAN-PART-2.md` §7.

Authentication:
- POST /auth/register
- POST /auth/login
- POST /auth/logout
- POST /auth/refresh
- POST /auth/password-reset/request
- POST /auth/password-reset/confirm
- POST /auth/change-password
- GET /me

Organization and settings:
- GET /organizations/me
- PATCH /organizations/me
- GET /settings, PATCH /settings
- GET /payment-methods, PATCH /payment-methods/:code

Stores:
- GET /stores, POST /stores, GET /stores/:id, PATCH /stores/:id

Users and roles:
- GET /users, POST /users, GET /users/:id, PATCH /users/:id
- POST /users/:id/deactivate, POST /users/:id/activate
- POST /users/:id/reset-password
- PUT /users/:id/roles (assignments by role id)
- GET /roles, POST /roles, GET /roles/:id, PATCH /roles/:id
- POST /roles/:id/deactivate, POST /roles/:id/activate

Catalog:
- GET /products, POST /products, GET /products/:id, PATCH /products/:id
- POST /products/:id/variants, PATCH /variants/:id
- POST /variants/:id/barcodes (no code = generate an internal barcode), DELETE /variants/:id/barcodes/:barcodeId
- GET /products/import/template, POST /products/import (validate and commit modes)
- GET /variants/search, GET /variants/lookup?code= (barcode or SKU lookup for POS)
- POST /uploads/product-image
- GET /categories, POST /categories, PATCH /categories/:id
- GET /brands, POST /brands, PATCH /brands/:id

Inventory:
- GET /inventory
- PUT /inventory/thresholds
- POST /inventory/opening
- POST /inventory/adjustments
- POST /inventory/receipts, GET /inventory/receipts, GET /inventory/receipts/:id
- GET /inventory/movements

Registers:
- GET /registers, POST /registers, PATCH /registers/:id
- POST /registers/:id/sessions/open
- GET /sessions, GET /sessions/current, GET /sessions/:id
- POST /sessions/:id/cash-movements
- POST /sessions/:id/close
- POST /sessions/:id/force-close

Sales:
- POST /sales
- GET /sales
- GET /sales/:id (the receipt is rendered from this response)
- GET /payments/reference-check

Customers:
- GET /customers, POST /customers, GET /customers/:id, PATCH /customers/:id
- GET /customers/:id/sales

Reports:
- GET /dashboard
- GET /reports/sales (grouping: day, store, cashier, product, payment method)
- GET /reports/inventory
- GET /reports/sessions
- CSV export via `?format=csv` on report endpoints

Audit:
- GET /audit-logs

All APIs must have DTO validation, authorization, pagination where applicable and consistent error responses.

## 11. Non-functional Requirements

- Normal read API requests should target under 500ms at the 95th percentile under expected load.
- Product search and barcode lookup should target under 500ms under normal load.
- Expected load assumption for the MVP **[default]**: up to 50 organizations, 10 stores per organization, 5 registers per store, 2,000 sales per store per day. Revisit before commercial launch.
- Checkout must preserve financial and inventory integrity under concurrent requests. Inventory decrements use conditional atomic updates or row locks, taken in a consistent order to avoid deadlocks.
- Authentication must use secure password hashing.
- Sensitive cookies must use secure configuration. The API is served from the same site as the frontend.
- Protect against unauthorized access and common web vulnerabilities.
- Maintain organization isolation: tenant context comes only from the authenticated token, and a Prisma extension scopes every tenant-owned query. PostgreSQL Row-Level Security is a post-MVP hardening item.
- Maintain audit trails.
- Automated backups with point-in-time recovery **[default]**: RPO ≤ 5 minutes, RTO ≤ 4 hours.
- Keep the POS bundle and API payloads small. Shops often run on mobile data.
- Support future horizontal scaling.
- Maintain modular and testable code.

### 11.1 Operating constraints

Power cuts and internet outages are common in the target market. Until offline checkout ships:

- The in-progress cart is saved in the browser and survives reloads and outages.
- Checkout retries with the same idempotency key, so a sale sent as the connection drops is never lost or duplicated.
- The POS never shows a receipt for a sale the server hasn't confirmed.
- Shops follow a documented **paper fallback** during outages. When the connection returns, those sales are entered as normal sales at the time of entry, with a note. **Backdated sale entry is not supported.**
- Platform operations (suspending an organization, support fixes) use administrative scripts. There is no platform admin UI in the MVP.

## 12. UI/UX Requirements

Two main application areas:

### Admin Dashboard

- Dashboard
- Stores
- Registers
- Employees
- Roles (read-only view of default role permissions)
- Products (including variants, barcode labels and CSV import)
- Categories and Brands
- Inventory (stock, receiving, adjustments)
- Stock Movements
- Customers
- Sales
- Register Sessions
- Reports
- Audit Logs
- Settings (organization, payment methods)

### Cashier POS

- Register selection and session opening
- POS Checkout
- Product Search
- Cart
- Payment
- Receipt
- Cash in/out
- Session close
- Recent Sales

Design principles:
- Professional SaaS interface.
- Responsive desktop and tablet support.
- Touch-friendly checkout.
- Clear navigation.
- Consistent components.
- Accessible forms.
- Loading, empty, error, offline and success states.
- Confirmation dialogs for sensitive actions.

## 13. MVP Development Milestones

| Weeks | Milestone |
|---|---|
| 1–2 | **M1 Foundation:** project setup, authentication, tenant context and Prisma scoping extension, cross-tenant test harness, organizations, stores, users, roles. Then custom roles (D16), before M2 |
| 3 | **M2 Catalog:** products, variants, barcodes and labels, categories, brands, CSV import |
| 4 | **M3 Inventory:** stock ledger, opening stock, receiving, adjustments, low-stock thresholds |
| 5–6 | **M4 Registers and POS checkout:** registers, sessions, cash movements, pricing module, idempotency, concurrency tests, receipts |
| 7 | **M5 Sales:** sales history, receipt reprint, customers |
| 8 | **M6 Dashboard and reporting:** dashboard, reports, CSV export |
| 9–10 | **M7 Hardening:** security review, checkout load test, backups, deployment, pilot fixes |

Target duration: 8–10 weeks. This is tight and depends on team size.

Before the MVP is declared done, run a **pilot with 1–2 real shops** (one mini-mart and one clothing shop).

## 14. Future Features

Do not include these in the initial MVP:

- Offline checkout and synchronization (first post-MVP priority).
- Mobile applications.
- Advanced purchase order workflows.
- Supplier management (MVP uses a free-text supplier name).
- Loyalty programs.
- Automated MMQR and wallet payment integration.
- Advanced accounting.
- Advanced analytics and daily summary tables.
- SaaS subscription billing.
- Multi-currency accounting.
- Stock transfers between stores.
- Physical stock counts.
- Credit sales (customers owing money).
- Price override at the till.
- Pre-defined discounts and promotions.
- Per-store pricing.
- Tax configuration and calculation (rates, inclusive/exclusive pricing, effective dates, exemptions, tax on receipts and reports).
- Sale voids and refunds (full and partial), including restocking and cash payout rules.
- Email invitations for employees.
- Multiple organizations per user (UI).
- Platform admin UI.
- Hold/park sale.
- Weighted and price-embedded barcodes.
- Silent receipt printing and cash drawer control.
- Variant option-matrix generator.
- Fractional quantities (sold by weight or length).
- Burmese UI language.
- PostgreSQL Row-Level Security.
- Profit and margin reports (cost is already snapshotted).

## 15. Definition of Done

Every feature must have:

- Completed UI.
- Completed API.
- Completed database migration.
- Request validation.
- Backend authorization.
- Business rule enforcement.
- Error handling.
- Unit tests where applicable. The pricing module is covered by table-driven tests.
- Integration tests for critical workflows, including concurrent checkout tests.
- Cross-tenant access tests for every new endpoint.
- No TypeScript errors.
- Successful frontend/backend integration.
- Verified acceptance criteria.

## 16. Instructions to Claude

Act as a senior product engineer and software architect.

Treat this PRD as the primary product specification.

Do not implement the entire application in one step.

First analyze the specification and identify contradictions, missing business decisions and architectural risks.

Then prepare:

1. System architecture.
2. Database ERD.
3. Prisma schema.
4. NestJS module structure.
5. API contracts.
6. Frontend application structure.
7. UI/UX screen specifications.
8. Implementation roadmap.
9. Testing strategy.

Present the technical plan for approval before implementation.

Once approved, implement one milestone at a time.

Do not silently change business rules or introduce unapproved features.

Maintain this PRD as the source of truth throughout development.

For every completed milestone, provide:
- Implemented features.
- Files created or modified.
- Database changes.
- API changes.
- Tests executed.
- Outstanding issues.
- Acceptance criteria status.

Prioritize correctness, data integrity, security, maintainability and usability over implementation speed.
