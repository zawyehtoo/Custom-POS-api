# RetailPOS – PRD Review

**Reviewed document:** PRD v1.0, now archived at `docs/archive/PRD-v1.0.md`
**Review date:** 2026-12-02
**Reviewer role:** Senior PM / Software Architect / Tech Lead
**Status:** D1–D15 approved by owner on 2026-12-02. PRD v1.1 signed off the same day and is now `docs/PRD.md`

> `PRD.md` has **not** been modified. Every change proposed here is a recommendation and needs approval before it goes into the PRD.

---

## 1. Executive Summary

The PRD is a **strong foundation**. It already covers the hard parts that most POS specs miss: server-side totals, idempotent checkout, atomic sale and inventory updates, NUMERIC money columns, sale snapshots, organization-scoped uniqueness, and an audit trail. The engineering principles are sound.

It is **not yet ready to build from**. The main gaps:

1. **The data model has unresolved shape questions** that block the Prisma schema: user identity versus tenant membership, product versus variant ownership of SKU, price and barcode, the undefined `StoreProduct` entity, and store-scoped versus organization-scoped roles.
2. **The money rules are under-specified.** The checkout formula handles only tax-exclusive pricing (yet inclusive pricing is required), discount allocation isn't defined, MMK rounding isn't defined, and the expected-cash formula ignores change, refunds and voids.
3. **The void, refund and register workflows conflict with each other.** Voids after a session closes would change a closed session. "Approved" refunds and cash movements have no approval workflow. Refund payout source isn't defined.
4. **The permission list is incomplete.** There are no permissions for registers, discounts, customers, roles, audit logs or cost-price visibility, and no default role→permission matrix.
5. **Onboarding blockers are missing.** There is no bulk product/opening-stock import (a mini-mart has thousands of SKUs), no register setup API, no staff login model for cashiers without email, and no receipt printing approach.
6. **The scope doesn't fit 8–10 weeks** under the Definition of Done (full UI, API, tests and acceptance verification per feature). Cuts are proposed in §8.
7. **Myanmar operating conditions** (power cuts, unstable connectivity, Zawgyi/Unicode text) are real risks for an online-only POS and aren't addressed.

**Verdict:** Approve the 14 decisions in §9 (10 of them block the schema), amend the PRD, then proceed to the architecture/ERD phase described in PRD §16.

---

## 2. PRD Completeness Assessment

| Area | Rating | Notes |
|---|---|---|
| Vision, target market, objectives | ✅ Complete | Clear. |
| Tech stack | ✅ Complete | Reasonable choices. Prisma has row-locking limitations (see R2). |
| Tenancy and hierarchy | ⚠️ Partial | Hierarchy diagram contradicts product and customer scoping (C1). User identity is unclear (C2). |
| RBAC | ⚠️ Partial | No role→permission matrix, no store-scoping model, missing permissions, "configurable" is undefined. |
| Auth and onboarding | ⚠️ Partial | No token/session strategy, no staff login model, no email provider, no platform super-admin. |
| Product catalog | ⚠️ Partial | Product vs variant fields conflict. `StoreProduct`, `Brand` and `Supplier` are undefined. No bulk import. |
| Inventory | ⚠️ Partial | Movement types, reason codes, receiving fields, costing and initial stock are undefined. |
| POS checkout | ⚠️ Partial | Good integrity rules. Discounts, cash tender/change, price-change handling and receipt printing are undefined. |
| Payments | ⚠️ Partial | Method list is good. Verification rule, reference requirements and per-org enablement are undefined. |
| Voids and refunds | ❌ Insufficient | Void vs refund distinction, approval flow, payout source and refund calculation are all undefined. |
| Register / cash | ⚠️ Partial | Expected-cash formula is incomplete. Session ownership, force-close and blind close are undefined. |
| Tax | ⚠️ Partial | Correctly flexible, but the calculation contradicts inclusive pricing. Per-line vs per-sale is undefined. |
| Currency / rounding | ❌ Insufficient | "Centralize rounding rules" is stated but no rule is given. MMK precision and cash rounding are undefined. |
| Reports / dashboard | ⚠️ Partial | Metrics (gross/net sales, refund date attribution, business day) are undefined. |
| Audit | ✅ Mostly complete | Retention and immutability aren't stated. |
| API design | ⚠️ Partial | About 40% of the needed endpoints are listed. Error format, pagination and idempotency headers aren't specified. |
| NFRs | ⚠️ Partial | No RPO/RTO, uptime target, expected load, or data retention. |
| Localization | ⚠️ Partial | Zawgyi/Unicode handling and Burmese receipt fonts are missing. |
| Milestones / timeline | ⚠️ Optimistic | See §8. |

---

## 3. Contradictions

| # | Contradiction | Where | Recommended resolution |
|---|---|---|---|
| C1 | The hierarchy places **Products, Inventory and Customers under Store**, but SKU is unique per *organization* and products "can be sold across multiple stores". | §3 vs §5.3, BR-005 | Products, categories, customers and tax rates are **organization-level**. Inventory, registers, sessions and sales are **store-level**. Redraw the §3 tree. |
| C2 | **User** is listed as an org-owned record, but "Users cannot access unauthorized organizations" and self-registration imply a cross-org identity. | §3 vs §5.1 | Global `User` identity plus `OrganizationMember` (see D1). |
| C3 | Product attributes include **SKU, barcode, cost and selling price at product level**, but there are also variants, a `ProductBarcode` entity (multiple barcodes), and inventory per *variant*. | §5.3 vs §9, BR-006 | Every product has ≥1 variant. SKU, barcodes, price and cost live on the **variant** (D2). |
| C4 | The checkout formula `Total = Taxable + Tax` is **tax-exclusive only**, but tax-inclusive pricing must be configurable. | §8 vs §6 | Define both formulas, with tax calculated per line (Appendix A). |
| C5 | The expected-cash formula (`opening + cash sales + approved movements`) **omits change given, cash refunds and voids**. | §5.5 | Use the full formula in Appendix B. |
| C6 | Voids are allowed with no time limit, but **closed sessions cannot be edited**. Voiding a sale from a closed session changes that session's cash. | §5.7 vs §5.5 | A void is only allowed while the original session is open. Afterwards it must be a refund (D6). |
| C7 | `refund.approve` and "restocking only when explicitly approved" imply an approval workflow, and "approved cash movements" implies another. **Neither workflow is defined.** | §4, §5.5, §5.6 | MVP: single-step, permission-gated actions with no pending/approve states (D6, D7). |
| C8 | BR-018 says "**organization currency** must be respected", but MVP is MMK-only and multi-currency is a future feature. | BR-018 vs §14 | Store `currency = 'MMK'` on org and sale for future-proofing. No currency selection UI. |
| C9 | **Delete permissions** (`product.delete`, `store.delete`) conflict with "archive" and "avoid hard deletes". | §4 vs §5.3, §9 | Rename to `*.archive`. No hard deletes for business records. |
| C10 | `inventory.transfer` is a permission, but transfers are a future feature. **Supplier** is a required entity and admin screen, but "advanced supplier management" is future and there is no supplier API. | §4, §5.6, §9, §12, §14 | Remove transfers from MVP permissions. Supplier becomes an optional free-text field on receiving in MVP (D12). |
| C11 | "Payment allocations must **equal** the total" breaks for cash, where tendered is more than due. | BR-014 | Record `amount` (applied) and `tenderedAmount`/`changeAmount` separately. Applied amounts must sum to total. |
| C12 | "**Configurable** RBAC" sits next to a fixed list of six default roles, and the extent of configurability isn't defined. | §4 | D3. |
| C13 | The Definition of Done (full UI, API, tests and acceptance for every feature) and the feature list **don't fit 8–10 weeks**. | §13 vs §15 | Scope cuts in §8. |

---

## 4. Business Logic Review (Ambiguities by Area)

### 4.1 Multi-tenant architecture
- **Tenant context source:** The PRD doesn't say how the active organization is determined per request (JWT claim? header? subdomain?). *Recommendation:* store `orgId` in the access token. If a user ever belongs to more than one org, use an explicit org-switch endpoint that issues a new token.
- **Platform operator:** There is no super-admin to suspend tenants, assist support, or view tenant health. *Recommendation:* MVP uses a CLI/seed script for platform operations. Platform admin UI is post-MVP. Add `Organization.status` (active/suspended) now.
- **Open signup:** It isn't stated whether anyone can create an org. *Recommendation:* open signup, flagged off in production until billing exists, or an invite-code gate.
- **Tenant data export and deletion:** Not specified. Defer, but don't design it out.

### 4.2 Organization and store relationships
- Store attributes are undefined. Proposed: name, **code** (used in transaction numbers), address, phone, timezone (default Asia/Yangon), receipt header/footer, tax registration number, status.
- It isn't stated whether an org-level user (Owner/Admin) automatically has access to all stores, including stores created later. *Recommendation:* yes. Org-scoped roles apply to all stores. Store-scoped roles apply only to the assigned stores.
- Store archival: what happens to open sessions, inventory and registers isn't stated. *Recommendation:* a store can only be archived when no sessions are open. Its data remains reportable.

### 4.3 Role-based access control
- **Role scope:** "Store Manager" only makes sense when bound to specific stores. The `UserRole` row needs a nullable `storeId`, where null means org-wide.
- **Default role→permission matrix:** Missing. Proposal in Appendix D.
- **Privilege escalation:** A user must not be able to grant a role containing permissions they don't hold, or edit the Owner role.
- **Owner protections:** There must be at least one active Owner. Admins can't deactivate or demote Owners. Ownership transfer isn't defined (post-MVP).
- **Permission freshness:** If permissions are embedded in the JWT, revocation lags until token expiry. *Recommendation:* the JWT carries identity and org only. Permissions are loaded per request from a short-lived cache.
- **Missing permissions:** `register.open/close/force_close`, `cash.movement`, `register.view_history`, `discount.apply`, `price.override` (if approved), `customer.view/create/update`, `role.manage`, `audit.view`, `report.export`, `user.deactivate`, `user.view`, `product.view_cost`.
- **Cost-price visibility:** Cashiers usually must not see cost or margin. Without `product.view_cost`, the product API leaks it.

### 4.4 Product and inventory management
- **Variant model:** It isn't stated whether a variant is a free-form list ("Red / M") or generated from option axes (Size × Colour). *Recommendation:* a free-form variant list in MVP. A matrix generator is post-MVP.
- **Unit and quantity:** It isn't stated whether quantities can be fractional (rice by viss, fabric by yard). *Recommendation:* integer quantities in MVP. Use `NUMERIC(12,3)` in the DB anyway so fractional units can be enabled later without migrating sales history.
- **Barcodes:** Products without manufacturer barcodes (clothing, cosmetics refills) need **barcode generation and label printing**. This is missing. *Recommendation:* MVP auto-generates an internal code and offers a simple printable label sheet. Weighted/price-embedded barcodes are post-MVP.
- **Bulk import:** Not mentioned. **This is an onboarding blocker.** Nobody hand-enters 3,000 mini-mart SKUs. *Recommendation:* CSV import for products/variants plus opening stock per store, in MVP.
- **Costing method:** Cost price exists but it isn't defined whether receiving updates it, or whether cost is last-cost or weighted-average. *Recommendation:* receiving updates the variant's cost to the last received cost. **Snapshot cost on every sale item** now, so profit reports are possible later. No COGS/margin reports in MVP.
- **Categories:** Flat or hierarchical isn't stated. *Recommendation:* flat for MVP.
- **Brand:** It's an entity but there is no API or UI. *Recommendation:* a simple org-level list, or free-text. Low priority.
- **`StoreProduct`:** Undefined. It probably means per-store price or availability. *Recommendation:* drop it from MVP. Price is org-wide. Availability is implied by the `Inventory` row (store × variant). Add per-store price overrides later.
- **Non-stock items** (services, gift wrapping, alterations): Not mentioned. *Recommendation:* a `trackInventory` flag on the product. Cheap to add now and avoids fake stock.

### 4.5 Stock movement tracking
- **Movement types** are undefined. Proposed enum: `OPENING`, `RECEIVE`, `SALE`, `VOID_RESTOCK`, `REFUND_RESTOCK`, `ADJUSTMENT_IN`, `ADJUSTMENT_OUT`, plus `TRANSFER_IN/OUT` and `COUNT` reserved for the future.
- **Adjustment reason codes** are needed (damaged, expired, lost/theft, count correction, other + note).
- **Movement fields:** store, variant, type, signed quantity, **resulting balance**, unit cost, reference (sale/refund/receipt id), actor, reason, timestamp.
- **Invariant:** `Inventory.quantity == Σ StockMovement.quantity` per (store, variant). The ledger is append-only. Corrections are new movements, never edits.
- **Negative stock:** "Prohibited by default" implies it's configurable, but the PRD doesn't say at which level. *Recommendation:* an org-level setting (default: prohibit). Many mini-marts start with inaccurate counts, and a hard block at checkout means a customer at the counter can't buy an item that is physically in hand. The setting lets owners choose.
- **Receiving:** Fields are undefined. Proposed: store, supplier (free-text in MVP), reference/invoice number, lines (variant, qty, unit cost), received by, date. No purchase orders.

### 4.6 POS checkout and payments
- **Discounts:** Completely undefined. These need deciding:
  - Line-level, cart-level, or both
  - Percentage, fixed, or both
  - Who may apply them, and whether there are limits
  - Allocation of cart discounts to lines (required for per-line tax and partial refunds)
  - Whether pre-defined discounts (the `Discount` entity) or ad-hoc discounts are used

  *Recommendation:* ad-hoc line and cart discounts (% or fixed), gated by `discount.apply`. Cart discounts are allocated pro-rata to lines. No promotions engine. Pre-defined `Discount` rules are post-MVP.
- **Price override / bargaining:** Common in Myanmar electronics and clothing retail, and not mentioned. Needs a decision (D5).
- **Price changed mid-cart:** The server recalculates, so the total the cashier quoted may differ from what's charged. *Recommendation:* the client sends `expectedTotal`. The server rejects with `409 TOTAL_MISMATCH` plus the fresh totals, and the cashier confirms. The customer is never silently charged a different amount.
- **Cash tender and change:** Record `tenderedAmount` and `changeAmount` on cash payments. Change can only come from cash.
- **Digital payment verification:** The PRD says not to trust screenshots, but doesn't define the procedure. *Recommendation:* the cashier confirms receipt in the merchant app or terminal before completing. A payment `reference` is **required** for KBZPay, WavePay, AYA Pay, MMQR and Bank Transfer, and optional for card/MPU (last 4 digits / approval code). Warn (don't block) when a reference is reused within the org, which catches replayed screenshots.
- **Payment methods per org:** Each org should enable/disable methods and rename "Other".
- **Credit sales (owed balances):** Selling on credit to known customers is common in Myanmar neighbourhood retail. Not mentioned. *Recommendation:* explicitly out of MVP, but confirm (D13).
- **Hold/park sale:** Not mentioned. Post-MVP.
- **Receipt:** Format, printer type and contents are undefined. *Recommendation:* 80mm (58mm optional) thermal via the browser print dialog. Contents: store info, transaction number, date/time in store timezone, cashier, lines, discounts, tax breakdown, payments, change, footer. Reprints are marked "REPRINT". Use a Burmese-capable font (Unicode) for product names. Silent printing and cash-drawer kick need a local print helper (post-MVP).
- **Transaction number:** Format and scope are undefined. *Recommendation:* per-store monotonic sequence, `{STORE_CODE}-{000001}`, allocated inside the checkout transaction (Appendix C).

### 4.7 Refund and void workflows
Proposed definitions (D6):

| | **Void** | **Refund** |
|---|---|---|
| When | Only while the **original register session is open** | Any time after sale (configurable window, default unlimited) |
| Scope | Whole sale only | Partial or full, **item and quantity based** |
| Stock | Always restocked | Restock chosen **per refund line** (damaged goods aren't restocked) |
| Money | Reverses the original payments within the same session | Paid out from the **refunding cashier's current open session** |
| Permission | `sale.void` | `refund.create` |
| Reporting | Excluded from sales entirely | Shown as negative sales on the **refund date** |
| Allowed if refunds exist | No | n/a |

Open questions resolved by this proposal:
- **Refund method:** Defaults to the original payment method. Cashiers can choose cash instead. Digital refunds are recorded as manual (the cashier sends the money via the wallet app) with a reference.
- **Cross-store refunds:** Allowed if the user has access to the refunding store. Restock goes to the **refunding** store.
- **Refund amount** is computed from the sale-item snapshot, not typed in. For the final remaining unit of a line, refund exactly the remainder so the sum of refunds equals the line total to the kyat.
- **Refundable remaining** is tracked per sale item (`refundedQuantity`). This is checked with the sale row locked (R1).
- **`refund.approve`:** Drop it from MVP. Two-step approval (pending → approved) adds states, UI and edge cases for little value. If manager sign-off is needed, use a manager-override prompt post-MVP.
- **Refunds without receipt:** Not allowed in MVP. Must reference a sale (BR-010).

### 4.8 Register and cash session management
- **Register setup:** There's no API to create or rename registers. Add CRUD.
- **Device binding:** A web app can't know which physical terminal it's running on. *Recommendation:* the cashier selects the register when opening a session. The browser remembers the last register (localStorage). One register can't have two open sessions (DB-enforced).
- **Session ownership (D7):** *Recommendation:* the session belongs to the user who opened it, and only that user sells on it. This keeps cash accountability clear. A shift change means close and reopen. One open session per user.
- **Blind close:** Whether the cashier sees the expected cash before counting isn't stated. *Recommendation:* blind close (cashier enters counted cash first, then sees the difference). This is standard loss-prevention practice.
- **Force close:** Sessions left open overnight, or by a cashier who left, can be closed by a manager with `register.force_close`. Audited.
- **Cash movements:** Paid-in and paid-out entries need a reason and are recorded immediately. Drop "approved" (C7).
- **Expected cash:** See Appendix B.
- **Denomination count:** Optional nice-to-have. Post-MVP.
- **Business day:** Reports use the **calendar day in store timezone**, not session date. Sessions crossing midnight are reported by sale timestamp.

### 4.9 Myanmar currency and tax configuration
- **MMK precision:** MMK has a 2-decimal ISO definition (pya), but pya aren't used in practice, and cash below roughly 50–100 Ks is rarely handled. *Recommendation:* store amounts as `NUMERIC(18,2)` and calculate with `Decimal`. Round every **stored monetary result** (line tax, line total, sale total) to **whole kyat, half-up**. Precision is an org setting (default 0) so the rule is centralized, not hardcoded.
- **Cash rounding:** If totals like 1,237 Ks occur (possible with tax-exclusive pricing), cashiers can't give exact change. *Recommendation:* an optional org setting "round cash totals to nearest 50/100 Ks", recorded as a separate `roundingAdjustment` on the sale. Default **off**. Enable it if pilot shops need it (D4).
- **Tax mode:** Org-level `taxMode ∈ {NONE, INCLUSIVE, EXCLUSIVE}`. Many small retailers may not be registered for Commercial Tax, so `NONE` must be a first-class default, not "0% rate". Consumer retail prices are usually displayed tax-inclusive. **Verify with a Myanmar tax professional**, as the PRD requires.
- **Tax rates:** Org-level list (name, rate, active). Each product is assigned zero or one rate. Calculated **per line**, rounded per line (Appendix A). Rate and amount are snapshotted on the sale item.
- **Effective dates:** Scheduled future-dated rate changes add significant complexity. *Recommendation:* MVP edits rates directly. Snapshots protect history, and the change is audited. Effective-dated rates are post-MVP unless a pilot customer needs them.
- **Tax exemptions:** A product with no tax rate is exempt. Customer-level exemptions are post-MVP.
- **Number/date format:** `25,000 Ks` vs `25,000 MMK`. The PRD says MMK. Confirm which appears on receipts.

---

## 5. Technical Risk Assessment

Severity: 🔴 High (data loss or financial error likely without mitigation) · 🟠 Medium · 🟡 Low

### R1 🔴 Concurrent checkout and inventory race conditions
**Risk:** Two registers sell the last unit at once. Both read `qty = 1`, both pass the check, and stock goes to −1, violating the no-negative-stock rule. The same applies to refund-vs-refund (exceeding refundable amount) and void-vs-refund on the same sale.
**Mitigation:**
- Decrement with a **conditional atomic update** inside the checkout transaction: `UPDATE inventory SET quantity = quantity - $n WHERE store_id=$s AND variant_id=$v AND quantity >= $n` (drop the `quantity >= $n` guard when negative stock is allowed). Zero rows affected means insufficient stock and the transaction rolls back with a per-line error.
- **Lock rows in a deterministic order** (sorted by variant id) to avoid deadlocks between carts containing the same items in different order.
- Refunds and voids: `SELECT ... FOR UPDATE` on the **sale row** first, then validate the remaining refundable quantity.
- A DB `CHECK (quantity >= 0)` can't be applied per org, because negative stock is an org setting. Rely on the conditional update instead, and cover it with a concurrency integration test (N parallel checkouts for the last unit, assert exactly one succeeds).
- **Prisma note:** Prisma has no native `SELECT FOR UPDATE`. Use `$executeRaw`/`$queryRaw` inside `$transaction`, or `updateMany` with a `quantity: { gte: n }` filter and check `count`. Interactive transactions default to a 5s timeout. Set it explicitly and keep checkout transactions short (no network calls inside).

### R2 🔴 Duplicate checkout and payment processing
**Risk:** A double-tap, a network retry after timeout, or a browser refresh creates two sales and deducts stock twice. Payments are recorded manually in MVP, so **a duplicate sale is the duplicate payment**.
**Mitigation:**
- The client generates an `Idempotency-Key` (UUID) **once per cart checkout attempt** and reuses it on retry.
- `UNIQUE (organization_id, idempotency_key)` on `Sale`. On conflict, return the existing sale (200) if the request hash matches, and `409 IDEMPOTENCY_KEY_REUSED` if it doesn't.
- Apply the same pattern to **refunds, voids, cash movements, session open and close**.
- The POS UI disables "Complete" while a request is in flight, and on network error **retries with the same key** rather than creating a new cart.
- Warn on payment `reference` reuse within the org (replayed screenshots).

### R3 🔴 Cross-tenant data access
**Risk:** One missing `where: { organizationId }` leaks another business's sales. IDOR via `GET /sales/:id` with a foreign UUID. A foreign key pointing to another tenant's store or product (e.g. a sale item referencing another org's variant).
**Mitigation (defence in depth):**
1. **Tenant context** is resolved once from the JWT into request-scoped context. It is never taken from the request body.
2. **Prisma client extension** auto-injects `organizationId` into every query on tenant-owned models and throws if context is missing. Repositories never build tenant filters by hand.
3. **Composite foreign keys** `(id, organization_id)` on every tenant-owned relation, so the DB itself rejects cross-tenant references (PRD §9 already asks for this. Prisma supports composite relations).
4. **Store-level authorization** on top of org scoping. A Store Manager of store A can't read store B.
5. **Automated cross-tenant test suite:** for every endpoint, org B's token against org A's resource ids must return 404 (not 403, to avoid confirming existence).
6. **PostgreSQL Row-Level Security:** strongest guarantee, but adds per-transaction `set_config` overhead and complicates Prisma pooling. *Recommendation:* post-MVP hardening (D10).

### R4 🟠 Historical sales data integrity
**Risk:** Reports change retroactively when product names, prices, tax rates, categories or the cashier's name change, or when a product is archived.
**Mitigation:**
- `SaleItem` snapshots: product name, variant name, SKU, barcode, category name, unit price, **unit cost**, quantity, line discount, allocated cart discount, tax rate name and %, tax amount, line total.
- `Sale` snapshots: store name/code, register name, cashier display name, customer name/phone (if any), tax mode, currency.
- Sales, sale items, payments, refunds and stock movements are **append-only**. No `UPDATE` of financial fields after completion (enforce in the service layer. Optionally revoke UPDATE via a DB role later).
- Reports query snapshots, not live product rows.

### R5 🔴 Financial calculation precision
**Risk:** JavaScript `number` floating-point errors (`0.1 + 0.2`), inconsistent rounding between frontend and backend, per-line vs per-invoice tax rounding mismatches, refund remainders that don't sum to the original.
**Mitigation:**
- `NUMERIC` columns, Prisma `Decimal` (decimal.js) in the backend, **money serialized as strings** in the API. Zod validates decimal strings, and the frontend never parses money to `number` for arithmetic.
- **One pricing module** (`calculateCart`) owns all formulas and rounding. It is pure and exhaustively unit-tested, with table-driven tests covering inclusive/exclusive, mixed rates, discounts and rounding.
- The frontend may run the same module for **display only** (shared package). The backend result is authoritative.
- Defined rounding (Appendix A): half-up, per line, whole kyat by default. Cart discount residuals are assigned to the largest line. Refunds of the last unit take the exact remainder.

### R6 🔴 Database transaction consistency
**Risk:** Partial writes (sale saved, stock not decremented), checkout during a concurrent register close, audit log missing for a completed action.
**Mitigation — the checkout transaction, in order:**
1. Lock and verify the register session is `OPEN` and owned by the user (`FOR UPDATE` on the session row, which serializes against close).
2. Check idempotency key.
3. Load variants, verify active and not archived, and calculate totals via the pricing module. Compare with `expectedTotal`.
4. Validate payments (sum = total, references present).
5. Allocate the transaction number (per-store counter row, `UPDATE ... RETURNING`).
6. Insert sale, items and payments.
7. Decrement inventory (conditional updates, sorted) and insert stock movements.
8. Insert the audit log.
9. Commit. The receipt is rendered **after** commit.

Isolation: `READ COMMITTED` plus explicit row locks/conditional updates is sufficient and avoids serialization-retry storms. Session close takes the same session lock.

### R7 🟠 Authentication and session security
- Access JWT (short TTL, ~15 min) plus **rotating refresh token in an httpOnly, Secure, SameSite cookie**, stored hashed server-side so it can be revoked.
- **Deactivation must be immediate:** check `user.status` and membership on each request (cached briefly) and revoke refresh tokens on deactivation. Otherwise "deactivated users cannot authenticate" isn't true for up to the token TTL.
- If frontend and API are on different origins, cookie + CSRF strategy needs deciding. *Recommendation:* serve the API under the same site (e.g. `app.example.com/api` via reverse proxy) to keep `SameSite=Lax/Strict` workable.
- Rate-limit login and password reset. Lock out after repeated failures. Audit both.

### R8 🔴 Connectivity and power reliability (Myanmar operating context)
**Risk:** Power cuts and internet outages are frequent in many areas. An online-only POS **can't sell during an outage**, which is the #1 adoption risk, and offline mode is deferred.
**Mitigation within MVP (without building offline sync):**
- Persist the in-progress cart to localStorage so a reload or outage doesn't lose it.
- Idempotent retry (R2), so a sale submitted at the moment the network drops is never duplicated or lost.
- Clear "offline — sale not completed" state in the POS UI. Never show a receipt before commit.
- Document a **manual fallback procedure** (paper log during the outage). Whether those sales are later entered as backdated sales is D14.
- Make lightweight POS bundle size and API payloads explicit performance goals (mobile data/4G tethering is common).
- Prioritize offline checkout as the first post-MVP release if pilots confirm the need.

### R9 🟠 Burmese text encoding (Zawgyi vs Unicode)
**Risk:** Many users still type Burmese in Zawgyi encoding. Product names entered in Zawgyi render as garbage on Unicode devices and receipts, and **search fails** because the same word has two byte sequences.
**Mitigation:** Store Unicode only. Detect Zawgyi input on product/customer name fields and convert or warn (Google's open-source `myanmar-tools` detector/converter). Low effort if done at the start. Painful to clean up later.

### R10 🟠 Reporting performance at scale
Aggregating `SaleItem` over months across stores will exceed the 500ms target as data grows. MVP: proper composite indexes (`organization_id, store_id, created_at`). Post-MVP: daily summary tables. Also define the expected load (stores per org, sales per day). No load target is stated.

### R11 🟡 Browser printing and hardware
Browser print dialogs are slow at the counter. Silent printing and cash-drawer kick (ESC/POS) aren't possible from a pure web page. MVP accepts the print dialog (Chrome kiosk mode `--kiosk-printing` removes it). A local print bridge is post-MVP.

### R12 🟡 Prisma limitations
Partial unique indexes (e.g. "one OPEN session per register") and `CHECK` constraints have limited Prisma schema support. Add them as raw SQL in migrations and document them, so `prisma db push` isn't used in production.

---

## 6. Missing Requirements — Prioritized Decision List

**Priority key:** **P0** blocks the schema or first milestones · **P1** blocks a later milestone · **P2** can take the recommended default without delaying the MVP

| # | Pri | Decision needed | Why it matters | Recommended approach | Blocks MVP? |
|---|---|---|---|---|---|
| M1 | P0 | User identity vs tenant membership | Shapes `User`, auth, JWT claims and every authorization check | Global `User` (unique email/username) + `OrganizationMember`. MVP UI assumes one org per user | **Yes** (schema, M1) |
| M2 | P0 | Role scoping (org vs store) | Store Managers must be limited to their stores | `UserRole(userId, orgId, roleId, storeId NULL)`. Null = all stores | **Yes** (M2) |
| M3 | P0 | Default role→permission matrix and missing permissions | Can't implement authorization without it | Appendix D | **Yes** (M2) |
| M4 | P0 | Product vs variant ownership of SKU, price, barcode | Core catalog schema | Always ≥1 variant. SKU, barcodes, price and cost on variant | **Yes** (M3) |
| M5 | P0 | `StoreProduct` meaning / per-store pricing | Schema | Drop in MVP. Org-wide price | **Yes** (M3) |
| M6 | P0 | Money precision and rounding rules | Every total, tax and refund depends on it | Appendix A. Whole kyat, half-up, per line | **Yes** (M5) |
| M7 | P0 | Tax model (mode, per-line, inclusive formula) | Checkout calculation | Org `taxMode`. Per-product rate. Appendix A | **Yes** (M3/M5) |
| M8 | P0 | Discount rules | Checkout calculation and refunds | Ad-hoc line and cart, % or fixed, pro-rata allocation, `discount.apply` | **Yes** (M5) |
| M9 | P0 | Void vs refund definitions, payout source, approval | Cash reconciliation and inventory correctness | §4.7 table. Drop `refund.approve` | **Yes** (M6, schema) |
| M10 | P0 | Register session ownership and expected-cash formula | Cash accountability | Session owned by opener. Appendix B. Blind close | **Yes** (M5) |
| M11 | P0 | Staff login model (cashiers often lack email) | Onboarding and auth design | Owner/admin creates staff with **username or phone + password**, email optional. Email invitations post-MVP. Owner uses email | **Yes** (M1) |
| M12 | P0 | Tenant isolation enforcement mechanism | Security foundation, hard to retrofit | Prisma extension + composite FKs + cross-tenant test suite. RLS post-MVP | **Yes** (M1) |
| M13 | P1 | Transaction number format and scope | Receipts, search | `{STORE_CODE}-{000001}`, per-store, allocated in-transaction | Yes (M5), easy default |
| M14 | P1 | Bulk product and opening-stock CSV import | Customers can't onboard without it | Add to MVP (M3/M4) | **Yes**, for pilot adoption |
| M15 | P1 | Negative stock setting scope | Checkout behaviour | Org-level setting, default prohibit | No, default OK |
| M16 | P1 | Stock movement types, adjustment reasons, receiving fields | Inventory schema | §4.5 | Yes (M4), easy default |
| M17 | P1 | Digital payment verification and reference rules | Fraud and reconciliation | Reference required for wallets/QR/bank transfer. Warn on reuse | No |
| M18 | P1 | Price/total mismatch handling | Customer charged the wrong amount | `expectedTotal` + `409 TOTAL_MISMATCH` | No |
| M19 | P1 | Receipt printing approach and contents | Cashier workflow | 80mm browser print, Unicode font, "REPRINT" mark | No |
| M20 | P1 | Report metric definitions (gross/net, refund attribution, business day) | Reports will disagree with each other otherwise | Net sales = gross − discounts − refunds, excluding tax. Refunds on refund date. Calendar day in store TZ | Yes (M7), easy default |
| M21 | P1 | Register CRUD API | Can't open sessions without registers | Add endpoints | Yes (M5), trivial |
| M22 | P1 | Cost-price visibility | Cashiers shouldn't see margins | `product.view_cost` permission | No |
| M23 | P1 | Email/SMS provider for password reset | Auth flows | AWS SES for owner email. Admin resets staff passwords | No |
| M24 | P2 | Barcode/label generation | Clothing/cosmetics without barcodes | Internal code + printable label sheet | No |
| M25 | P2 | Zawgyi handling | Data quality and search | Detect + convert on input | No (cheap if early) |
| M26 | P2 | Platform super-admin | Tenant support and suspension | CLI/scripts in MVP. `Organization.status` field | No |
| M27 | P2 | Non-stock items (`trackInventory`) | Services, alterations | Add flag | No |
| M28 | P2 | Backups RPO/RTO, uptime, expected load | Infra sizing | RDS automated backups + PITR, RPO ≤ 5 min, RTO ≤ 4 h. State the load assumption | No |
| M29 | P2 | Audit log retention and immutability | Compliance | Append-only, never deleted in MVP | No |
| M30 | P2 | API conventions (error envelope, pagination, decimal-as-string, idempotency header) | Consistency | Define in API contract phase | No |

---

## 7. Recommended Improvements to the PRD

Proposed edits. None have been applied to `PRD.md`.

1. **§3 Architecture:** Redraw the hierarchy. Org-level: users/members, roles, products, categories, customers, tax rates, payment methods. Store-level: registers, sessions, inventory, sales, stock movements.
2. **§4 Roles:** Add the role→permission matrix (Appendix D), role scoping, the missing permissions, and renames (`*.delete` → `*.archive`). Remove `inventory.transfer` and `refund.approve` from MVP.
3. **§5.3 Products:** Specify the variant model, `trackInventory`, CSV import, internal barcode generation, and cost snapshot.
4. **§5.4 Checkout:** Add the discount rules, cash tender/change, `expectedTotal` check, payment reference rules, receipt spec, and transaction number format.
5. **§5.5 Registers:** Add register CRUD, session ownership, blind close, force close, and the full expected-cash formula.
6. **§5.6 Inventory:** Add movement types, adjustment reasons, receiving fields, ledger invariant, and negative-stock setting scope.
7. **§5.7 Sales:** Replace with the void/refund definition table (§4.7).
8. **§6 Localization:** Add the rounding rule, tax modes, cash rounding setting, Zawgyi handling, and receipt font.
9. **§8 Calculation:** Replace with Appendix A (both tax modes, per-line, allocation, rounding).
10. **§9 Entities:** Remove `StoreProduct` (MVP). Add `OrganizationMember`, `CashMovement`, `StoreSequence`, `InventoryReceipt`/`ReceiptItem`, `PaymentMethod` (org config), `RefreshToken`. Make `Supplier` optional/deferred. Make `Discount` (pre-defined) deferred.
11. **§10 API:** Mark the list as illustrative. Add the missing groups: registers CRUD, sessions list/detail, cash movements, variants, barcodes, tax rates, payment methods, receiving, imports, roles, members/deactivate, password reset, refunds list, customers detail/update, receipts, CSV export, idempotency header convention.
12. **§11 NFRs:** Add expected load, RPO/RTO, uptime, POS bundle size, and audit retention.
13. **New §: Operating constraints:** Connectivity/power assumptions and the manual fallback procedure.

---

## 8. MVP Scope Recommendations

### 8.1 Keep (core value, already well specified)
Multi-tenant orgs and stores · default roles · products with simple variants · categories · per-store inventory with movement ledger · receiving · manual adjustments · registers and sessions with cash movements · POS checkout with split payments · voids and refunds · customers (basic) · audit log · core reports with CSV export · dashboard (today's numbers + one sales chart).

### 8.2 Simplify

| Feature | PRD as written | MVP recommendation |
|---|---|---|
| Configurable RBAC | Custom roles implied | **Fixed default roles** with data-driven permissions in the DB. Custom role editor post-MVP |
| Product variants | Undefined depth | Free-form variant list. No option-matrix generator |
| Tax | Rates, exemptions, effective dates, inclusive/exclusive | Org tax mode + per-product rate + snapshots. **No effective-date scheduling** |
| Refund approval | `refund.approve`, restock approval | **Single-step**, permission-gated. Restock chosen per line |
| Cash movements | "Approved" | Recorded with reason. No approval state |
| Employee onboarding | Email invitation | **Admin creates staff directly.** Invitations post-MVP |
| Supplier | Entity + admin screen | Free-text supplier on receiving |
| Brand | Entity | Simple list (or free-text) |
| Dashboard | Daily/weekly/monthly charts | Today's KPIs + one sales-over-time chart with date range |
| Tenant isolation | Implied full rigor | App-level + composite FKs + tests. **RLS post-MVP** |

### 8.3 Defer (in addition to PRD §14)
`StoreProduct` / per-store pricing · pre-defined discounts and promotions · stock transfers and counts (already future) · effective-dated tax rates · custom role editor · email invitations · platform admin UI · price override (unless D5 says otherwise) · hold/park sale · credit sales · weighted barcodes · silent printing / cash drawer · Burmese UI.

### 8.4 Add (missing but necessary for a usable MVP)
- **CSV import** of products/variants and opening stock (onboarding blocker)
- **Register CRUD**
- **Internal barcode generation** and printable labels
- **`expectedTotal` mismatch** protection
- **Cart persistence and idempotent retry** for unstable connectivity
- **Zawgyi detection** on text inputs
- **`product.view_cost`** permission

### 8.5 Timeline
Team size isn't stated. As written, with the §15 Definition of Done, this is realistically **12–16 weeks** for a small team. With the cuts above, **8–10 weeks is achievable but tight**. Proposed re-sequencing:

| Wk | Milestone |
|---|---|
| 1–2 | Foundation: monorepo, auth, tenancy context + Prisma extension, cross-tenant test harness, orgs/stores, members/roles |
| 3 | Catalog: products/variants/categories/tax rates, CSV import |
| 4 | Inventory: ledger, receiving, adjustments, opening stock, low-stock |
| 5–6 | Registers + POS checkout: pricing module, idempotency, concurrency tests, receipts |
| 7 | Sales history, voids, refunds, customers |
| 8 | Dashboard + reports + CSV export |
| 9–10 | Hardening: security review, load test of checkout, backups, deployment, pilot fixes |

**Strong recommendation:** run a **pilot with 1–2 real shops** (one mini-mart, one clothing shop) before calling MVP done. Their feedback on negative stock, cash rounding, credit sales and offline needs will settle several open decisions with evidence.

---

## 9. Decisions Requiring Your Approval

**Outcome (2026-12-02): all 14 decisions approved as recommended.** D5: price override is excluded from the MVP.

**Follow-up (2026-12-02), D15:** the owner moved **tax, sale voids and refunds** to a future release. D6 and D8 are superseded and kept here as the proposed design for when those features are built. The tax and refund parts of Appendix A, and the void and refund terms in Appendix B, don't apply to the MVP.

Items marked ⛔ block the Prisma schema.

| # | Decision | Recommendation |
|---|---|---|
| ⛔ D1 | **Identity model** | Global `User` + `OrganizationMember`. MVP UI assumes one org per user. Access JWT carries `userId` + `orgId`. Permissions are loaded per request |
| ⛔ D2 | **Catalog model** | Every product has ≥1 variant. SKU, barcode(s), price and cost on the variant. Drop `StoreProduct`. Single org-wide price. Add `trackInventory` flag |
| ⛔ D3 | **RBAC scope** | Six fixed default roles (Appendix D), stored as data. Roles assignable org-wide or per store. No custom role editor in MVP *(changed by D16 on 2026-12-03: custom roles added before M2, see PRD §4.1)*. Add missing permissions. Drop `refund.approve` and `inventory.transfer` |
| ⛔ D4 | **Money and rounding** | `NUMERIC(18,2)`, Decimal math, money as strings in the API. Round to whole kyat, half-up, per line. Cash rounding to 50/100 Ks as an optional org setting, **default off** |
| ⛔ D5 | **Discounts and price override** | Ad-hoc line + cart discounts (% / fixed) with `discount.apply`. Cart discount allocated pro-rata. **Price override: not in MVP** (or gated by `price.override` if bargaining shops are pilot customers — your call) |
| ⛔ D6 | **Void vs refund** | Void = whole sale, only while the original session is open, auto-restock. Refund = item/qty-based, single-step, per-line restock choice, paid from the refunder's current session, reported on the refund date |
| ⛔ D7 | **Register sessions** | Session owned by the opener (only they sell on it). One open session per register and per user. Blind close. Manager force-close. Cash movements recorded with a reason, no approval. Expected cash per Appendix B |
| ⛔ D8 | **Tax model** | Org `taxMode` = NONE (default) / INCLUSIVE / EXCLUSIVE. One rate per product. Per-line calculation. Snapshots on sale. No effective-date scheduling in MVP. Rules to be confirmed by a Myanmar tax professional |
| ⛔ D9 | **Staff authentication** | Owners sign up with email. Staff are created by owner/admin with username or phone + password, email optional. Admin resets staff passwords. Email invitations post-MVP |
| ⛔ D10 | **Tenant isolation** | Prisma extension auto-scoping + composite FKs + mandatory cross-tenant test suite. PostgreSQL RLS deferred to post-MVP hardening |
| D11 | **Negative stock** | Org-level setting, default **prohibit** |
| D12 | **Scope changes** | Accept the §8 simplify / defer / add lists, including **adding CSV import** and **deferring Supplier management** to a free-text field |
| D13 | **Credit sales (owed balances)** | Confirm **out of MVP** |
| D14 | **Outage fallback** | MVP: cart persistence + idempotent retry + documented paper fallback. **No backdated sale entry.** Offline checkout is the first post-MVP priority |

Once these are approved, the next step (per PRD §16) is: an updated PRD (with your sign-off on the edits), then system architecture, ERD, Prisma schema, module structure and API contracts for review, still before any application code.

---

## Appendix A — Proposed Checkout Calculation

All arithmetic uses `Decimal`. `round()` = half-up to org currency precision (default 0 = whole kyat).

**Per line `i`:**
```
gross_i          = qty_i × unitPrice_i
lineDiscount_i   = (% → round(gross_i × pct)) | (fixed, ≤ gross_i)
afterLine_i      = gross_i − lineDiscount_i
```

**Cart discount allocation** (pro-rata on `afterLine_i`):
```
cartDiscount     = (% → round(Σ afterLine × pct)) | (fixed, ≤ Σ afterLine)
alloc_i          = round(cartDiscount × afterLine_i / Σ afterLine)
residual         = cartDiscount − Σ alloc_i  → added to the line with largest afterLine
net_i            = afterLine_i − alloc_i
```

**Tax per line:**
```
EXCLUSIVE:  tax_i = round(net_i × rate_i)            lineTotal_i = net_i + tax_i
INCLUSIVE:  tax_i = round(net_i × rate_i / (1+rate_i)) lineTotal_i = net_i
NONE:       tax_i = 0                                lineTotal_i = net_i
```

**Sale:**
```
subtotal   = Σ gross_i
discount   = Σ lineDiscount_i + cartDiscount
tax        = Σ tax_i
total      = Σ lineTotal_i (+ roundingAdjustment if cash rounding enabled and payment is cash-only)
```

**Refund of `k` units from line `i`** (already refunded `r_i` units):
```
if r_i + k == qty_i:  refund = lineTotal_i − alreadyRefundedAmount_i   (exact remainder)
else:                 refund = round(lineTotal_i × k / qty_i)
```
The tax portion is computed the same way, so refunded tax is also exact.

## Appendix B — Expected Cash Formula

```
expectedCash = openingFloat
             + Σ cash payment amounts applied to completed sales in session   (tendered − change)
             − Σ cash payment amounts of sales voided in session
             − Σ cash refunds paid out in session
             + Σ paid-in movements
             − Σ paid-out movements
difference   = countedCash − expectedCash
```

## Appendix C — Transaction Number Allocation

- Table `StoreSequence(storeId PK, nextSaleNo, nextRefundNo)`.
- Inside the checkout transaction: `UPDATE store_sequence SET next_sale_no = next_sale_no + 1 WHERE store_id = $1 RETURNING next_sale_no - 1`.
- Format: `{STORE_CODE}-{zero-padded 6+}`, e.g. `YGN01-000123`. Refunds: `YGN01-R000045`.
- Gapless (rolled back with the transaction). Serializes number allocation per store, which is acceptable at retail volumes.

## Appendix D — Proposed Default Role → Permission Matrix

O = Owner · A = Org Admin · M = Store Manager (store-scoped) · C = Cashier (store-scoped) · I = Inventory Staff (store-scoped) · Acc = Accountant

| Permission | O | A | M | C | I | Acc |
|---|---|---|---|---|---|---|
| dashboard.view | ✓ | ✓ | ✓ | | ✓ | ✓ |
| organization.view | ✓ | ✓ | | | | ✓ |
| organization.update / settings.update | ✓ | ✓ | | | | |
| store.create / store.archive | ✓ | ✓ | | | | |
| store.view | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| store.update | ✓ | ✓ | ✓ | | | |
| user.view / user.create / user.update / user.deactivate | ✓ | ✓ | ✓¹ | | | |
| user.assign_role / role.manage | ✓ | ✓² | | | | |
| product.view | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| product.create / product.update / product.archive | ✓ | ✓ | ✓ | | ✓ | |
| product.view_cost | ✓ | ✓ | ✓ | | ✓ | ✓ |
| inventory.view | ✓ | ✓ | ✓ | ✓³ | ✓ | ✓ |
| inventory.adjust / inventory.receive | ✓ | ✓ | ✓ | | ✓ | |
| pos.access / sale.create | ✓ | ✓ | ✓ | ✓ | | |
| discount.apply | ✓ | ✓ | ✓ | ✓⁴ | | |
| register.open / register.close / cash.movement | ✓ | ✓ | ✓ | ✓ | | |
| register.force_close / register.view_history | ✓ | ✓ | ✓ | | | ✓⁵ |
| sale.view | ✓ | ✓ | ✓ | ✓⁶ | | ✓ |
| sale.void | ✓ | ✓ | ✓ | | | |
| refund.create | ✓ | ✓ | ✓ | | | |
| customer.view / customer.create / customer.update | ✓ | ✓ | ✓ | ✓ | | ✓⁵ |
| report.view / report.export | ✓ | ✓ | ✓ | | | ✓ |
| audit.view | ✓ | ✓ | | | | ✓ |

¹ Store Manager can only manage Cashier/Inventory Staff in their own stores.
² Admin can't assign or modify the Owner role.
³ Stock levels only, no cost.
⁴ Whether cashiers may discount at all is a business choice. Remove this if discounts should be manager-only.
⁵ Read-only.
⁶ Own sales / current session only.
