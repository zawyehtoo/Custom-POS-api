# Milestone 5 Report: Sales and Customers

Scope (Technical Plan Part 2 §10, PRD §5.7 and §5.8): sales list and detail, receipt reprint, and customers with stats and purchase history.
Exit criteria: cashiers see only their own sales, and a sale's snapshot values stay the same after the product is edited. Both are met (see Tests).

Before M5, the API was restructured so each feature module has a module, controller, service, repository and `dto.ts` file. The layout is described in the README under "Code layout".

## Features

- **Sales history** (admin `/sales`):
  - **Filters:** search (part of a sale number, or a payment reference in any case), store, payment method, cashier (shown to people who can view employees), a date range in local days, and a customer (from a customer's page). Filters and the page number are kept in the URL, so links and the back button work.
  - **Table:** sale number, date and time in the store's timezone, store, cashier, customer or "Walk-in", item count, payment methods (e.g. "Cash + KBZPay") and total. Secondary columns appear only on wider screens, so the total stays visible on a 768-wide tablet.
- **Sale detail** (`/sales/[id]`):
  - **Header and items:** store, register, cashier, customer (linked to the customer's page), note, and items with SKU, quantity, unit price, discount and line total.
  - **Totals and payments:** subtotal, discount, rounding and total, then payments with reference, tendered and change.
  - **Reprint receipt:** prints the 80 mm receipt marked **REPRINT**, as the POS's recent-sales screen does.
- **Customers** (`/customers`):
  - **List:** searchable by name or phone; a typed `09…` matches the stored `+959…`.
  - **New customer dialog:** name, phone, email, address and note, with Zawgyi hints on the text fields. A duplicate phone shows on the phone field.
- **Customer detail** (`/customers/[id]`):
  - Lifetime spend, number of sales and last purchase.
  - Contact details and an **Edit** dialog.
  - Purchase history, with a link to the full list in Sales.
  - People without `sale.view` see a short note instead of the history.
- **Who sees which sales** (made exact per store):
  - Cashiers see only their own sales.
  - People with `register.view_history` or `report.view` in a store see every sale in that store, and only their own elsewhere.
  - Before, holding either permission in any store showed every store's sales. This applies to the list, the detail page and purchase history.
- **Snapshots:** sales show the product name, price, customer name and phone, cashier and store name as they were at the time of sale. Renaming or repricing a product, or editing a customer, doesn't change past sales.

## API

- `GET /sales` gained these filters: `cashierId`, `customerId`, `method`, `q` (number or payment reference), and `from`/`to` (ISO datetimes, `to` exclusive).
- `POST /customers` now takes `email`, `address` and `note` as well as `name` and `phone`.
- `GET /customers/:id` adds `lifetimeSpend`, `salesCount` and `lastPurchaseAt` (all stores, every cashier).
- `PATCH /customers/:id` (`customer.update`): an empty phone, email, address or note clears it. A duplicate phone returns `409 DUPLICATE` with `details.field = 'phone'`.
- `GET /customers/:id/sales` needs `customer.view` and `sale.view`. It uses the same visibility rule as `GET /sales`.
- New audit action: `customer.updated`, with before and after values.

## Database

No migration. Customer email, address and note already existed in the M1 schema.

## Shared package `@zawyehtoo/shared` 0.6.0 (not yet published)

- `salesQuery` gained the new filters.
- `createCustomerSchema` gained email, address and note; there is a new `updateCustomerSchema`.
- `CustomerDto` gained `email`, `address` and `note`; there is a new `CustomerDetailDto`.

## Tests

| Check | Result |
|---|---|
| API tests (Jest, PostgreSQL) | **213 passed**, 11 suites (was 203). New: `sales.test.ts` (6). The cross-tenant suite has 3 new `:id` routes (GET and PATCH `/customers/:id`, `/customers/:id/sales`), a sales search case, and a check that business A's customer is untouched |
| M5 exit: cashiers see their own sales | Two cashiers in different stores each see only their own sales. A user who manages store A and is a cashier in store B sees all of store A's sales and only their own in B; this case failed under the old rule. Asking for another cashier's sales returns nothing |
| M5 exit: snapshots | After renaming a product, changing its price and editing the customer, the sale still shows "Green tea" at 1,500 and the customer's old name and phone (API test). In the browser, after renaming the customer, sale YGN01-000003 still showed the old name |
| Filters | Number fragment, payment reference in a different case, method, customer, cashier and date range (API test). In the browser: searching "0002" and filtering by KBZPay |
| Browser walkthrough | Opened the KBZPay sale: items, the 900 discount, 11,600 total, and payments with reference KBZ-58201 were shown. Reprint rendered the receipt marked REPRINT; the browser pane blocks the print dialog. Created a customer (phone saved as +959…), sold to her at the POS, and her page showed 4,300 Ks, 1 sale and the purchase. Edited her name. Checked the sales table at 1280, 1024 and 768 wide: no horizontal page scroll, and Total visible |
| API typecheck, ESLint | Clean |
| Web typecheck, ESLint | Clean |

## Open issues

- **Phones are shown as stored (+959…)**, not in the local 09… format.
- **The cashier filter lists every employee**, not only people who have made sales.
- **The sale page's back link goes to the unfiltered list.** The browser's back button keeps the filters.
- **The "who sees which sales" rule** is still inferred from existing permissions (`register.view_history` or `report.view`). An explicit permission could replace it if shops ask.

## To release

1. Commit the API, tag `shared-v0.6.0` and wait for the publish.
2. In the web repo, run `npm install @zawyehtoo/shared@0.6.0 --save-exact`, then commit and push.
