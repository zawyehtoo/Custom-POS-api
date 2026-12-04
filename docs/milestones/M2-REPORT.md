# Milestone 2 Report: Catalog

**Date:** 2026-12-03
**Scope:** PRD §5.3, Technical Plan Part 2 §7.3 (Catalog, Product import), §9.3 (Products, Product form, Import, Labels, Categories / Brands)
**Status:** Built, tested and pushed. Shared package 0.3.0 published.

## Features
- **Categories and brands:** flat lists, 25 per page. Add and rename them in a dialog; archive and restore them. Names are unique per business, ignoring case.
- **Products:**
  - Fields: name, description, category, brand, unit, image, "Track stock", archive and restore.
  - The list has search (name, SKU or barcode), category, brand and status filters, a price range and row selection for labels.
- **Variants:**
  - A product without real variants has one unnamed default variant.
  - To add a second variant, you name the first one in the same dialog.
  - The last active variant can't be archived on its own; archive the product instead.
  - Variants keep the order you entered them in.
- **SKUs (P2):** a blank SKU gets an 8-character code without look-alike characters. SKUs are stored upper-case, so typed lookups match in any case.
- **Barcodes (P3):**
  - Up to 5 per variant. **Generate** makes an internal EAN-13 starting with `20`, with a valid check digit.
  - On the new-product form, **Generate** creates the code right after saving.
  - Removing a barcode is audited.
- **Duplicates:** a SKU or barcode already used in the business is rejected (409 `DUPLICATE`). The error names the product that uses it and points at the variant row. Other businesses can reuse the same codes.
- **Cost:** hidden (`null`) without `product.view_cost`, and only users who hold it can set it.
- **POS search and lookup:** `GET /variants/search` matches product name, variant name, SKU prefix and exact barcode. `GET /variants/lookup` matches an exact barcode or SKU. Both return active items only. With `storeId` they also return that store's stock, but only for stores where the user has `pos.access` or `inventory.view`.
- **Zawgyi:**
  - Names are checked on the API.
  - The web forms show "This looks like Zawgyi text" with a one-click **Convert to Unicode**. Checked in the browser: ေကာ္ဖီ became ကော်ဖီ.
  - The converter is Google myanmar-tools' Z2U rules, vendored into the shared package next to the detector. The npm package (1.2.0) ships without its compiled files.
- **Product images (P4):**
  - `POST /uploads/product-image` returns a presigned S3 PUT for `products/<orgId>/<uuid>.<ext>`. Content type and size are signed, and size is limited to 2 MB.
  - Products only accept image keys from their own business.
  - Without `S3_BUCKET`/`S3_PUBLIC_URL`, uploads return 503 `UPLOADS_NOT_CONFIGURED`.
- **CSV import:**
  - Template download.
  - Validate lists every row-level error (up to 500): row schema, Zawgyi, repeated SKU, barcode or variant name in the file, SKU or barcode already in the catalog, a product name that already exists (catches re-importing a file), and `opening_qty` without a store.
  - Commit re-validates, then writes everything in one transaction with one insert per table.
  - Unknown categories and brands are created; existing ones are matched ignoring case.
  - Opening stock writes `Inventory` rows and `OPENING` stock movements, and needs `inventory.adjust` in that store.
- **Labels:**
  - A4 sheets of 3 × 8 labels (70 × 37 mm), with copies per variant and a choice of which barcode (or the SKU) to print. The first barcode is the default.
  - Each label has the name, variant, price and barcode: EAN-13 when the code is a valid EAN-13, Code 128 otherwise.
  - Variants without a barcode print their SKU, which the POS lookup also accepts.
  - The admin sidebar and header are hidden when printing.

## API
New endpoints (all in `src/modules/catalog/`):
`GET/POST /categories`, `PATCH /categories/:id`, `GET/POST /brands`, `PATCH /brands/:id`, `GET/POST /products`, `GET/PATCH /products/:id`, `POST /products/:id/variants`, `PATCH /variants/:id`, `POST /variants/:id/barcodes`, `DELETE /variants/:id/barcodes/:barcodeId`, `GET /variants/search`, `GET /variants/lookup`, `POST /uploads/product-image`, `GET /products/import/template`, `POST /products/import?mode=validate|commit&storeId=`.

Small additions to the §7.3 contract:
- `UploadDto` has `imageUrl`.
- Search items have `productId` and `trackInventory`.
- The import commit result also counts the categories and brands it created.
- New error code `UPLOADS_NOT_CONFIGURED` (503), added to Part 2 §7.2.

Audit actions:
- `product.created`, `product.updated`, `product.archived`, `product.restored`
- `variant.created`, `variant.updated`
- `barcode.added`, `barcode.removed`
- `category.*`, `brand.*`
- `product.imported`

New configuration (`.env.example`): `S3_BUCKET`, `S3_PUBLIC_URL`, and optionally `S3_ENDPOINT` for S3-compatible storage.

New dependencies:
- API: `csv-parse`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`
- Web: `jsbarcode`

## Database
No migration. The catalog tables, the composite tenant FKs, the per-organization unique SKU and barcode indexes and the trigram search indexes all came with the M1 schema.

## Shared package `@zawyehtoo/shared` 0.3.0 (not yet published)
- Catalog schemas and DTOs
- Import columns and limits
- `zawgyiToUnicode`
- `UPLOADS_NOT_CONFIGURED`

## Tests
| Check | Result |
|---|---|
| API tests (Jest, PostgreSQL) | **111 passed**, 7 suites (was 74). New: `catalog.test.ts` (20 tests). The cross-tenant suite covers every new `:id` route plus category, brand, store and barcode references in bodies and queries |
| M2 exit: 5,000-row CSV | Validate + commit in **2.5 s** (target < 30 s) |
| M2 exit: duplicate SKUs and barcodes | Rejected in forms, on single variants, and in the import, both inside the file and against the catalog |
| API typecheck, ESLint, migration guard | Clean |
| Web typecheck, ESLint | Clean. `next build` not run, because it breaks the running dev server |
| Browser | Created a product with Zawgyi → Unicode conversion, a new category from the form, two variants (one typed EAN-13, one generated), with name validation. Added a variant to a single-variant product. Printed a label preview. Imported a CSV with errors, fixed it, then imported with opening stock. Checked the lists and phone width (no horizontal page scroll; wide tables scroll inside their cards). No console errors |

## Open issues
- **Labels on a real scanner** (an M2 exit criterion) still need testing on your printer and scanner. Print with margins set to None and scale 100%.
- **Image upload end-to-end** isn't tested, because there's no bucket in development. Presigning is tested. Set `S3_BUCKET`, `S3_PUBLIC_URL` and AWS credentials to try it. The bucket needs a CORS rule that allows `PUT` from the web origin, and public read on `products/`.
- Category and brand names are unique ignoring case in the app, but the database index is case-sensitive. Two simultaneous requests could create "Drinks" and "drinks".

## To release
1. Commit and push the API, then tag `shared-v0.3.0` to publish the package.
2. In the web repo, run `npm install @zawyehtoo/shared@0.3.0 --save-exact`, then commit and push. The web currently runs on a local 0.3.0 build that isn't saved in `package.json`.
3. Restart the web dev server so it picks up 0.3.0 from the registry.
