# Milestone 4 Report: Registers and POS

**Date:** 2026-12-07
**Scope:** PRD §5.4, §5.5, §5.9, §8, §11.1. Technical Plan Part 1 §1.6–1.8. Part 2 §7.3 (Checkout, Register sessions), §7.4, §9.2 (POS), §9.3 (Sessions), §11.2 (pricing), §11.3 (concurrency)
**Status:** Built and tested locally. Not committed yet.

## Features
- **Register sessions:**
  - Open a register with the opening cash.
  - One open session per register and one per user. The database enforces both; a lost race returns `REGISTER_IN_USE` or `USER_HAS_OPEN_SESSION`.
  - Reopening your own register returns the existing session (200). This makes opening idempotent (BR-019).
  - Only the person who opened a session can sell on it (BR-015).
- **Cash in/out:** paid in or paid out, with a reason of 3–200 characters. Requires an `Idempotency-Key`: a retry returns the same movement, and a different body with the same key is refused.
- **Blind close:** the cashier enters the counted cash first and sees the summary only after closing.
  - The expected cash follows PRD §5.5: opening + cash applied to sales (tendered − change) + paid in − paid out.
  - The summary also shows the difference (Over / Short / Balanced), cash sales, paid in/out, totals by method, the number of sales and the cash movements.
  - Closing an already-closed session returns it unchanged.
- **Force close:** a manager with `register.force_close` enters the counted cash and a required note. The session is marked force-closed and the action is audited.
- **Pricing module** (`@zawyehtoo/shared` `priceCart`, PRD §8):
  - Line % or fixed discounts, a cart discount allocated in proportion with the rounding residual on the largest line, and cash rounding to 50 or 100 Ks when every payment is cash.
  - Exact integer arithmetic (amounts converted to whole cents), with no floating point and no new dependency.
  - The API's result is authoritative; the POS runs the same code for display.
  - One addition to §8.2: with amounts in fractions of a kyat, a line's rounded share could exceed the line itself. Each share is capped at its line, and any leftover goes to the next largest line, so no line goes below zero.
- **Checkout** (`POST /sales`, Technical Plan §1.6):
  - Runs in one transaction:
    - Takes the `Idempotency-Key` and locks the session row (close takes the same lock).
    - Checks the session is open and owned, store access and `discount.apply`.
    - Rejects archived items (`ARCHIVED_ITEM`).
    - Prices the cart and compares it with `expectedTotal` (`TOTAL_MISMATCH` with the server totals).
    - Checks payments: enabled methods, references required for KBZPay/WavePay/AYA Pay/MMQR/Bank Transfer, change only on cash and never more than tendered, amounts summing exactly to the total, at most one cash payment.
    - Numbers the sale from the per-store sequence (gapless).
    - Writes the sale, items and payments with snapshots (BR-016), then takes the stock through the M3 ledger (`SALE` movements, only for stock-tracked products, in variant order).
    - Writes the audit entry.
  - A retry with the same key and body returns the original sale (200). A different body with the same key gets `IDEMPOTENCY_KEY_REUSED`.
- **Payment reference check:** `GET /payments/reference-check` warns (never blocks) when a reference was used before. It ignores case and returns up to 5 sales.
- **Customers (POS picker only):** search by name or phone (a typed `09…` matches the stored `+959…`) and quick-create with name and phone. Phones are unique per business. Customer detail and history come in M5.
- **POS (`/pos`, full screen):**
  - **Register select:** register cards showing "Available" or "In use by … since …", the last-used register highlighted, and an opening cash prompt.
  - **Checkout:**
    - **Product grid on open:** a category bar ("All items" plus each active category with products) and a product grid. Each card shows the photo, or a coloured tile with the name's initials, plus name, price, store stock ("Out of stock" in red) and a badge with the quantity already in the cart. The grid loads 36 at a time with **Show more**.
    - Scan (the scanner types the code and presses Enter) or type to search; typed searches cover every category. Out-of-stock items can't be added unless negative stock is allowed.
    - Cart: item count, customer row, quantity stepper, line discount (shown in green with the amount saved), remove, cart discount (tap to edit), clear (with confirmation), and a large total and **Pay** button.
    - **Hold / resume:** **Hold** parks the current sale so the next customer can be served. **Held (n)** lists parked sales with customer, items, total and time held. Resuming one swaps it with the current sale. Held sales are kept on the device per cashier, and payments are taken again on resume.
    - Top bar: store and register, cashier, online status, and the date and time in the store's timezone. On narrow screens the action buttons show icons only, with their labels kept for screen readers.
    - Shortcuts: F2 search, F8 customer, F9 pay.
  - **Payment dialog:**
    - Shows total due and remaining. Only enabled methods are offered, and Cash disappears once used.
    - Cash: tendered amount, quick buttons (Exact, the next 1,000 / 5,000 / 10,000), and change in large type.
    - Digital methods: a reference field (required where needed) with a warning if the reference was used before.
    - A rounding line appears when the sale is all cash. **Complete sale** is enabled only when the remaining amount is 0.
  - **Outcomes:** each checkout result from §9.2 is handled:
    - `TOTAL_MISMATCH`: old vs new total, then **Use new prices**.
    - `INSUFFICIENT_STOCK`: the line is marked "Only N available".
    - `ARCHIVED_ITEM`: the line is marked "No longer for sale".
    - Network error or 5xx: "Sale not completed" and **Retry** with the same key.
    - `SESSION_NOT_OPEN`: back to register select, with the cart kept.
    - Success: receipt preview with **Print** and **New sale**. Offline: a banner, and Complete is disabled.
  - **Cart saved in the browser** (`localStorage`, per user) on every change: lines, discounts, customer, payments and the idempotency key. Tested by reloading with payments entered.
  - **Receipt:**
    - 80 mm layout (58 mm supported by the component), printed through the browser.
    - Contents: store name, address and phone, receipt header, number, date and time in the store's timezone, cashier, register, customer, lines with discounts, subtotal, discount, rounding, total, payments with references, tendered and change, footer.
    - Reprints are marked REPRINT. It uses the bundled Burmese font.
    - Only the receipt prints: it's rendered at the top level of the page, and everything else is hidden while printing.
  - **Recent sales** (`/pos/sales`): this session's sales, newest first, each with receipt and **Reprint**.
  - **Close register** (`/pos/close`): blind count, then the summary with **Print summary**.
- **Admin:** **Register sessions** page (list with store and status filters; detail with the summary, or **Force close** for an open session). The sidebar gains **POS** and **Register sessions**.

## API
New endpoints:
- `POST /registers/:id/sessions/open`
- `GET /sessions/current`
- `GET /sessions`, `GET /sessions/:id`
- `POST /sessions/:id/cash-movements`, `/close`, `/force-close`
- `POST /sales`, `GET /sales`, `GET /sales/:id`
- `GET /payments/reference-check`
- `GET /customers`, `POST /customers`

Additions and choices beyond §7.3:
- **POS item search:** `GET /variants/search` takes `categoryId` and `page`, and `q` is now optional. With no `q` it lists items in name order, for browsing the POS grid. It returns `hasMore`, and `limit` goes up to 60.
- **Registers:** `RegisterDto.openSession` (`{ id, openedBy, openedAt }`), for the register cards.
- **Sales:**
  - `SaleDto.store` includes the current address, phone, timezone, and receipt header and footer, so the receipt can be printed from `GET /sales/:id`. It also has `currency` and `cartDiscount`.
  - `GET /sales` takes only `sessionId` and `storeId` for now; the full filters come with the M5 sales screen.
  - **Who sees which sales:** cashiers see only their own sales. People with `register.view_history` or `report.view` in the store see all of them. This rule is inferred from existing permissions, since the plan doesn't name one; M5 may add an explicit permission.
- **Sessions:** `GET /sessions` rows are `SessionRowDto` (closed by, expected, counted, difference, force-closed). A closed session's detail includes `note`.
- **Error details:**
  - `TOTAL_MISMATCH` details: `{ subtotal, discountTotal, roundingAdjustment, total, lines: [{ variantId, unitPrice, lineTotal }] }`.
  - `INSUFFICIENT_STOCK` now uses the documented details shape `[{ variantId, requested, available }]` everywhere, including the M3 inventory endpoints.
  - A disabled payment method is a 400 `VALIDATION_ERROR` on `payments.N.method`.
- **Ordering:** sale items and payments keep the order they were entered in. They get ids that sort in entry order, because there's no position column and every payment gets the same timestamp.
- **New audit actions:** `session.opened`, `session.closed`, `session.force_closed`, `cash.paid_in`, `cash.paid_out`, `sale.completed`, `customer.created`.

## Database
No migration. Sessions, cash movements, sales, items, payments, customers and the store sale sequence, plus the partial unique indexes (one open session per register and per user, one cash payment per sale), all came with the M1 schema.

## Shared package `@zawyehtoo/shared` 0.5.0 (not yet published)
- `priceCart`, `toCents`, `fromCents`, `PricingError`
- Session, checkout, sale, reference-check and customer schemas and DTOs
- `RegisterDto.openSession`

## Tests
| Check | Result |
|---|---|
| API tests (Jest, PostgreSQL) | **203 passed**, 10 suites (was 132). Includes browsing by category with paging. New: `pricing.test.ts` (37) and `pos.test.ts` (18). The cross-tenant suite covers every new `:id` route, plus checkout with another business's session, variant or customer, and the store filters |
| Pricing module | 100% statement and branch coverage, enforced by `npm run test:pricing`, which now runs in CI. Covers table cases (percent and fixed line discounts, half-up rounding, allocation with positive and negative residuals, the line cap, cash rounding to 50 and 100, zero-value carts, precision 2) and **10,000 random carts**, checking that allocations sum to the cart discount, no line goes negative, and the totals reconcile |
| §11.3 concurrency | 1. 20 parallel checkouts for the last unit: one sale, stock 0, one `SALE` movement. 2. The same key 5× in parallel: one sale, all five return it. 3. Checkout racing close, 5 rounds: either the sale is in the close summary, or it fails with `SESSION_NOT_OPEN`. 4. Two users opening one register: one session. 5. 50 parallel sales: numbers 1–50 with no gaps. 6. Parallel sales and adjustments: quantity = Σ movements, never negative |
| M4 exit: session summary | Matches the PRD §5.5 formula (API test, and in the browser: expected 61,800 = 50,000 + 7,000 + 6,800 − 2,000; counted 61,500; Short −300) |
| M4 exit: split cash + KBZPay on a tablet | In the browser at 768 × 1024: scanned a barcode twice (quantity 2), searched and added an item, 10% line discount (PRD example: 12,500 − 900 = 11,600), 7,000 cash + 4,600 KBZPay with a reference, reloaded mid-payment (cart and payments kept), completed as `YGN01-000001`, receipt shown |
| POS grid and hold (browser) | Categories and products shown on open. Tapping Drinks then Coca-Cola twice showed a quantity badge of 2. Searching "chips" while Drinks was selected found the item in Snacks. Held a sale, served another, then resumed it (the two swapped). Checked at 1280 wide, 1024 × 768 landscape and 768 × 1024 portrait, with no horizontal page scroll |
| Other browser checks | Out-of-stock line flagged "Only 1 available" with nothing sold. Cash change (10,000 tendered on 6,800 → 3,200). Paid out with a reason. Blind close and summary. Register sessions list. No horizontal page scroll at tablet width |
| API typecheck, ESLint, migration guard | Clean |
| Web typecheck, ESLint | Clean. The web's `tsconfig` target went from ES2017 to ES2020 for BigInt; this affects type checking only, since Next compiles for browsers on its own |

## Open issues
- **Printing on a real 80 mm printer** (an M4 exit criterion) needs your printer. Choose the receipt printer, set margins to None, and use the printer's own paper size if it ignores the page size.
- **The "who sees which sales" rule** is provisional (see API).
- **Test data:** the walkthrough used a new local test business, "Shwe Taung Mini Mart (test)" (store YGN01). Its Till 2 session is still open. Your Golden Lotus Mart data wasn't touched.
- **Held sales are per device.** A sale held on one till can't be resumed on another. Moving them to the API is the upgrade if shops ask.
- From earlier milestones: labels on a real scanner; adjusting archived products with stock left.

## To release
1. Commit and push the API, then tag `shared-v0.5.0` to publish the package.
2. In the web repo, run `npm install @zawyehtoo/shared@0.5.0 --save-exact`, then commit and push.
3. Restart the web dev server.
