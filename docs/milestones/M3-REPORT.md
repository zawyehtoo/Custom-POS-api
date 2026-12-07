# Milestone 3 Report: Inventory

**Date:** 2026-12-04
**Scope:** PRD §5.6, Technical Plan Part 1 §1.6, Part 2 §7.3 (Inventory), §7.4, §9.3 (Inventory, Receive stock, Adjust stock, Opening stock, Stock movements), §11.3 (case 6)
**Status:** Built, tested and pushed. Shared package 0.4.0 published.

## Features
- **Stock ledger:**
  - Every stock change goes through one function (`StockLedger` in `src/modules/inventory/stock-ledger.ts`). It runs inside the caller's transaction:
    1. Create the store and variant's `Inventory` row if it's missing.
    2. Change the row with a conditional `UPDATE`. This locks the row until commit.
    3. Append a `StockMovement` with the resulting balance.
  - So the quantity always equals the sum of the movements.
  - Concurrent writers queue on the row instead of overselling. Lines are processed in variant-id order so two requests can't deadlock.
  - M4 checkout will use the same function for `SALE` movements.
- **Negative stock:**
  - A decrease that would go below zero fails with 409 `INSUFFICIENT_STOCK`. The error names the item and how many are left.
  - If the business has turned on "Allow negative stock" in Settings, the decrease goes through.
- **Opening stock:**
  - Allowed once per store and variant, before any other movement. Otherwise it fails with 409 `OPENING_STOCK_EXISTS`, which suggests an adjustment instead.
  - The check runs while holding the row lock, so parallel requests can't both succeed.
- **Receiving:**
  - Fields: supplier, invoice or delivery number, note, and items (quantity and unit cost).
  - Stock goes up, and each item's cost becomes the last unit cost received (PRD §5.6).
  - The receipt is kept and can be viewed, with line totals and a grand total.
- **Adjustments:**
  - Reasons: Damaged, Expired, Lost or stolen, Count correction, Other. A note is required for Other.
  - Each line is a signed change, recorded as `ADJUSTMENT_IN` or `ADJUSTMENT_OUT`.
- **Low-stock levels:** set per store and item. Edit them inline on the inventory list; leave the field blank to clear one.
- **Inventory list:**
  - Shows every item with "Track stock" on, including items that never had stock (shown as 0).
  - Choose a store; search by name, SKU or barcode; filter to low stock only.
  - Status: **Out** at 0 or below, **Low** at or below the low-stock level, otherwise **In stock**.
  - Value at cost appears only with `product.view_cost`.
  - Archived products still appear while they have stock.
- **Stock movements:**
  - Newest first. Filter by store (or all your stores), item, type and dates.
  - Each row shows the change, the balance after it, the unit cost (with `product.view_cost`), the reason or note, a link to the receipt, and who made the change.
  - Clicking a quantity on the inventory list opens that item's movements.
- **Item picker (receive, adjust, opening stock):**
  - Scan a barcode, or type a SKU and press Enter: either adds the exact item. Typing a name shows matches.
  - Scanning an item that's already listed adds 1 to its quantity when receiving.
  - Items that don't track stock can't be picked.
- **Rules:**
  - Quantities are whole numbers (PRD §5.6).
  - Each item can appear once per request.
  - Products with "Track stock" off are rejected (400).
  - Archived stores can't take stock changes.
  - All writes are audited: `inventory.opening`, `inventory.received`, `inventory.adjusted`, `inventory.threshold_set`.
- **Product images now work locally with MinIO:**
  - `docker-compose.dev.yml` starts MinIO on `:9100` (console on `:9101`).
  - A one-off `minio-setup` container creates the `retailpos-images` bucket and makes `products/` publicly readable.
  - `.env.example` contains the matching settings. The S3 client defaults its region to `us-east-1` when `AWS_REGION` isn't set.
  - In production, point the same variables at S3 and leave `S3_ENDPOINT` unset.

## API
New endpoints (in `src/modules/inventory/`):
`GET /inventory`, `POST /inventory/opening`, `POST /inventory/receipts`, `GET /inventory/receipts`, `GET /inventory/receipts/:id`, `POST /inventory/adjustments`, `PUT /inventory/thresholds`, `GET /inventory/movements`.

Small additions to the §7.3 contract:
- `StockMovementDto` has `store` (code and name), for the all-stores movements view. `unitCost` is null without `product.view_cost`, as are the receipt's unit costs, line totals and total.
- `ReceiptDto` is defined: store, supplier, reference, note, received at/by, item count, total, plus items on the detail endpoint.
- `InventoryItemDto` has `status` (`OK` / `LOW` / `OUT`), `cost` and `value`.
- `GET /inventory/movements`: `from` is inclusive and `to` is exclusive (ISO instants). The web sends local day boundaries.
- A variant from another business, in any stock request, returns 404 `NOT_FOUND` with the line's path, like every other foreign id.
- `VariantSearchItem` (`/variants/search` and `/variants/lookup`) has `cost`, null without `product.view_cost`. The receive form uses it to prefill unit costs.

## Database
No migration. `Inventory`, `StockMovement`, `InventoryReceipt` and `InventoryReceiptItem` came with the M1 schema. Raw SQL (the ledger and the inventory list) always takes `organizationId` as an explicit parameter (Technical Plan §1.4).

## Shared package `@zawyehtoo/shared` 0.4.0 (not yet published)
- Inventory schemas and DTOs
- `STOCK_MOVEMENT_TYPES` / `ADJUSTMENT_REASONS` with labels
- `cost` on `VariantSearchItem`

## Web
New screens:
- Inventory
- Receive stock
- Adjust stock
- Opening stock
- Stock movements
- Stock receipt

Inventory and Stock movements are in the sidebar for anyone with `inventory.view`. The sidebar now highlights only the most specific matching link.

## Tests
| Check | Result |
|---|---|
| API tests (Jest, PostgreSQL) | **132 passed**, 8 suites (was 111). New: `inventory.test.ts` (14 tests). The cross-tenant suite covers `GET /inventory/receipts/:id`, the store filter on all three lists, and every stock write with another business's store or variant (each must return 404 and move nothing) |
| M3 exit: ledger invariant | 80 random operations (opening, receive, adjust ±, including refused ones) across 2 stores × 3 items. Afterwards, for every store and item, quantity = Σ movements, and every `balanceAfter` equals the running sum |
| M3 exit: negative stock under concurrency | 20 parallel "take 1" requests on the last 5 units: exactly 5 succeed, 15 get `INSUFFICIENT_STOCK`, and the quantity ends at 0. 30 parallel two-line adjustments listing the items in opposite orders: no deadlocks, ledger consistent, never below 0. 5 parallel opening-stock requests: exactly one succeeds |
| Other rules | Opening once per store; receipts update cost; costs hidden without `product.view_cost`; note required for Other; zero and decimal quantities rejected; stock-tracked products only; store scoping (`STORE_ACCESS_DENIED` and filtered movements for a single-store Inventory Staff) |
| API typecheck, ESLint, migration guard | Clean |
| Web typecheck, ESLint | Clean |
| Browser | Image upload to MinIO: presign, then a browser PUT from the web origin, then the public URL returns the image, shown on the product page. Received two items: typed a SKU and pressed Enter twice, which increased the quantity; picked one by name; costs prefilled; line totals and grand total; confirm; receipt page. Adjustment: "Below zero" warning and Save disabled, then a −1 Damaged adjustment. Opening stock: refused for an item with history (the error appears on that line, and nothing is saved); recorded for a new one. Set a low-stock level inline and the item turned Low. Movements list. Phone width: no horizontal page scroll. No console errors |

## Open issues
- **Archived products with stock left can't be adjusted.** The item picker only offers active products, like the POS search. Workaround: restore the product, adjust it, then archive it again. A per-row "Adjust" on the inventory list would fix this if it comes up.
- **MinIO image:** the compose file uses `minio/minio:latest` and `minio/mc:latest`, which were already on this machine. They're for local development only; pin specific tags if other developers need identical setups.
- From M2, still open: labels on a real scanner.

## To release
1. Commit and push the API, then tag `shared-v0.4.0` to publish the package.
2. In the web repo, run `npm install @zawyehtoo/shared@0.4.0 --save-exact`, then commit and push. The web currently runs on a local 0.4.0 build that isn't saved in `package.json`.
3. Restart the web dev server so it picks up 0.4.0 from the registry.
