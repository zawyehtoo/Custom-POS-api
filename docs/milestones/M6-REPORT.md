# Milestone 6 Report: Dashboard and Reports

Scope (Technical Plan Part 2 §10, PRD §5.2 and §5.10): the dashboard, sales, inventory and register-session reports, and CSV export.
Exit criteria:
- **Report totals reconcile with the sales list for the same filters:** met (API test and browser).
- **CSV opens correctly in Excel with Burmese text:** the files are UTF-8 with a byte-order mark and the Burmese text is tested byte for byte, but no one has opened one in Excel yet (see Open issues).

## Metric definitions (PRD §5.10)

- **Gross sales** = Σ quantity × unit price.
- **Discounts** = line discounts + each line's share of the cart discount.
- **Net sales** = gross − discounts. Cash rounding is not part of net sales.
- **Collected** (payment-method report and dashboard): the amounts taken per method. These include cash rounding, so their total is net sales + rounding, which is the sum of sale totals. The pages say so in a footnote.
- **Business day:** a sale's date in its store's timezone. Report dates are calendar days (`YYYY-MM-DD`, inclusive), so a sale at 00:30 Yangon time counts on that day, not the previous UTC day. "Today" on the dashboard is each store's own today.

## Features

- **Dashboard** (the admin Home page, for `dashboard.view`):
  - **Filters:** store, and the presets Today, Last 7 days (default), Last 30 days, This month or Custom. Kept in the URL.
  - **Cards:** net sales today, sales today, and the low-stock count. The count links to Inventory with the low-stock filter on; Inventory now reads `?lowStock=true`.
  - **Chart:** daily net sales over the range, with every day shown, including zero days. Each bar has a tooltip with date, amount and sales count; the peak is labelled; screen readers get a summary.
  - **Tables:** sales by store, sales by payment method (with the cash-rounding footnote), and the 10 lowest-stock items.
  - People without `dashboard.view` keep the setup cards.
- **Reports** (`/reports`, for `report.view`): tabs for Sales, Inventory and Sessions, with filters in the URL.
  - **Sales:** group by day, store, cashier, product (with SKU and quantity) or payment method (sales and amount collected). Totals row; default range is this month.
  - **Inventory:** stock on hand per store and item, threshold, and a Low/Out badge, with a "Low stock only" filter. Unit cost and value at cost appear only for people with `product.view_cost`.
  - **Sessions:** register, opened by, opened and closed times in the store's timezone, open and force-closed badges, opening, expected and counted cash, and the difference (Balanced / Short / Over). Totals cover closed sessions only.
- **Export CSV** (`report.export`): downloads exactly the report on screen.
  - **Encoding:** UTF-8 with a byte-order mark, so Excel reads Burmese text correctly.
  - **Format:** plain numbers with no thousands separators, so Excel can sum them, and a totals row. Session times are local, as `2026-12-07 20:54`.
  - **Formula guard:** names starting with `=`, `+`, `-` or `@` get a leading apostrophe, so Excel shows them as text instead of running a formula.
- **Permissions:**
  - A report covers only the stores where the user holds `report.view`; for CSV, `report.export` as well.
  - Asking for another store returns 403 `STORE_ACCESS_DENIED`; an unknown or other business's store returns 404.
  - The dashboard works the same way with `dashboard.view`.

## API

- `GET /dashboard?storeId=&from=&to=` (`dashboard.view`)
- `GET /reports/sales?groupBy=day|store|cashier|product|paymentMethod&storeId=&from=&to=&format=json|csv` (`report.view`; CSV also needs `report.export`)
- `GET /reports/inventory?storeId=&lowOnly=&format=`
- `GET /reports/sessions?storeId=&from=&to=&format=`
- Dates are `YYYY-MM-DD`, at most 366 days, and `from` ≤ `to`; otherwise `VALIDATION_ERROR` on the field.
- New module `src/modules/reports` in the module/controller/service/repository/dto layout. All its SQL is in `reports.repository.ts`, with `organizationId` explicit. Each query first narrows `createdAt` to a day either side of the range, so the existing `(organizationId, storeId, createdAt)` index is used, and then applies the exact per-timezone date check.

## Database

No migration.

## Shared package `@zawyehtoo/shared` 0.7.0 (not yet published)

New file `schemas/reports.ts`:
- Queries: `dashboardQuery`, `salesReportQuery`, `inventoryReportQuery`, `sessionsReportQuery`.
- DTOs: `DashboardDto`, `SalesReportDto`, `InventoryReportDto`, `SessionsReportDto`.
- Helpers: `SALES_REPORT_GROUPS`, `MAX_REPORT_DAYS` and `daysInRange`.

## Tests

| Check | Result |
|---|---|
| API tests (Jest, PostgreSQL) | **230 passed**, 12 suites (was 213). New: `reports.test.ts` (8). The cross-tenant suite has the dashboard and every report as list filters (business B never sees A's stores, items or sessions), plus 404 for A's store on each |
| M6 exit: reconciliation | Two stores, line and cart discounts, cash rounding, and a split cash + KBZPay sale. For day, store, cashier and product, the rows sum to the totals: gross 21,060, discounts 1,382, net 19,678. Payment methods sum to collected 19,698 = net + 20 rounding. Report totals match the sales list for the same business days in count, Σ totals and sale ids |
| Business day | A sale at 18:00 UTC on 10 January appears on 11 January (Yangon) |
| CSV | Byte-order mark, header row, Burmese product name intact, a comma in a name quoted, `=SUM(A1)` exported as `'=SUM(A1)`, totals row, `Content-Disposition` filename |
| Dashboard | Today card, a 7-point series with zero days, by store, by method, low stock (count and top item), a single store, and date validation |
| Inventory and sessions | Value at cost only with `product.view_cost`; low-only filter; session expected 12,000, counted 11,700, difference −300; open sessions listed but not totalled |
| Permissions | Store-scoped viewer sees only their store (3 of 4 sales); another store returns 403; CSV without `report.export` returns 403; a cashier gets 403 on reports and the dashboard |
| Browser | Dashboard: 6 Dec 18,400 and 7 Dec 4,300, total 22,700 (equal to the three sales in the sales list); cash 18,100 and KBZPay 4,600. Reports by product: gross 23,600 − 900 = 22,700. Sessions: Till 1 300 short, Till 2 open. Inventory with values. No horizontal page scroll at 768 wide; no console errors |
| API and web typecheck, ESLint | Clean |

## Open issues

- **Excel itself not tried.** Open an exported CSV in Excel once to confirm. The file format is tested, but the in-browser download wasn't clicked, because the browser pane would save a file to disk.
- **Inventory report is unpaginated** (stores × items). This is fine for pilot shops; page it if a business passes about 50,000 rows (marked in the code).
- **The dashboard's payment footnote** has no ± rounding figure, because the dashboard response doesn't carry the rounding total.

## To release

1. Commit the API, tag `shared-v0.7.0` and wait for the publish.
2. In the web repo, run `npm install @zawyehtoo/shared@0.7.0 --save-exact`, then commit and push.
