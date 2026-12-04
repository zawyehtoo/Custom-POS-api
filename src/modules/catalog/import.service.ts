import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import {
  barcode,
  blankAsUndefined,
  IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  money,
  optionalText,
  quantity,
  sku,
  text,
  type ImportCommitResult,
  type ImportError,
  type ImportPreviewProduct,
  type ImportValidateResult,
} from '@zawyehtoo/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { assertCan, auth } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';
import { generateSku } from './catalog.service';

const blankAsNull = <T extends z.ZodType>(s: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), s.optional()).transform((v) => v ?? null);

const rowSchema = z.object({
  product_name: text(120),
  variant_name: optionalText(60).transform((v) => v ?? null),
  sku: blankAsUndefined(sku),
  barcode: blankAsNull(barcode),
  price: money,
  cost: blankAsNull(money),
  category: blankAsNull(text(60)),
  brand: blankAsNull(text(60)),
  unit: blankAsNull(text(20)),
  opening_qty: blankAsNull(quantity),
});
type Row = z.output<typeof rowSchema> & { row: number };

interface Plan {
  rows: number;
  errors: ImportError[];
  /** Products keyed by lower-case name, rows in file order. */
  products: Map<string, Row[]>;
}

export const IMPORT_TEMPLATE =
  '﻿' +
  [
    IMPORT_COLUMNS.join(','),
    'Coca-Cola 330ml,,COKE330,8850999000017,1200,900,Drinks,Coca-Cola,can,24',
    'Cotton T-shirt,Red / M,,,15000,9000,Clothing,,pcs,',
  ].join('\r\n') +
  '\r\n';

/**
 * CSV product import (Technical Plan Part 2 §7.3). Validate reports every problem;
 * commit re-validates and writes everything in one transaction, or nothing.
 */
@Injectable()
export class ImportService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrisma,
    private readonly audit: AuditService,
  ) {}

  async validate(file: Buffer, storeId?: string): Promise<ImportValidateResult> {
    const plan = await this.plan(file, storeId);
    const badRows = new Set(plan.errors.map((e) => e.row));
    return {
      rows: plan.rows,
      validRows: plan.rows - [...badRows].filter((r) => r > 0).length,
      products: plan.products.size,
      errors: plan.errors.slice(0, 500),
      preview: [...plan.products.values()].slice(0, 20).map(
        (rows): ImportPreviewProduct => ({
          name: rows[0].product_name,
          category: first(rows, 'category'),
          brand: first(rows, 'brand'),
          variants: rows.map((r) => ({
            name: r.variant_name,
            sku: r.sku ?? null,
            barcode: r.barcode,
            price: r.price,
            openingQty: r.opening_qty,
          })),
        }),
      ),
    };
  }

  async commit(file: Buffer, storeId?: string): Promise<ImportCommitResult> {
    const plan = await this.plan(file, storeId);
    if (plan.errors.length) {
      throw new AppError('VALIDATION_ERROR', 'The file has errors. Validate it again and fix them first.', plan.errors.slice(0, 500));
    }
    const { orgId, userId } = auth();
    const groups = [...plan.products.values()];
    const result: ImportCommitResult = {
      productsCreated: groups.length,
      variantsCreated: 0,
      categoriesCreated: 0,
      brandsCreated: 0,
      openingStockLines: 0,
    };

    await this.db.$transaction(
      async (tx) => {
        // Categories and brands: reuse by name (any case), create the rest.
        const ids = async (kind: 'category' | 'brand') => {
          const names = unique(groups.map((rows) => first(rows, kind)));
          const model = tx[kind] as unknown as typeof tx.category;
          const existing = await model.findMany({ where: { name: { in: names, mode: 'insensitive' } } });
          const map = new Map(existing.map((e) => [e.name.toLowerCase(), e.id]));
          const missing = names.filter((n) => !map.has(n.toLowerCase()));
          const created = missing.map((name) => ({ id: randomUUID(), name, organizationId: orgId }));
          if (created.length) await model.createMany({ data: created });
          created.forEach((c) => map.set(c.name.toLowerCase(), c.id));
          return { map, created: created.length };
        };
        const categories = await ids('category');
        const brands = await ids('brand');
        result.categoriesCreated = categories.created;
        result.brandsCreated = brands.created;

        // Ids are made here so each table is written with one createMany (5,000 rows in seconds).
        const products: object[] = [];
        const variants: object[] = [];
        const barcodes: object[] = [];
        const inventory: object[] = [];
        const movements: object[] = [];
        const base = Date.now();
        for (const rows of groups) {
          const productId = randomUUID();
          const category = first(rows, 'category');
          const brand = first(rows, 'brand');
          products.push({
            id: productId,
            organizationId: orgId,
            name: rows[0].product_name,
            categoryId: category ? categories.map.get(category.toLowerCase()) : null,
            brandId: brand ? brands.map.get(brand.toLowerCase()) : null,
            unit: first(rows, 'unit') ?? 'pcs',
          });
          rows.forEach((r, i) => {
            const variantId = randomUUID();
            variants.push({
              id: variantId,
              organizationId: orgId,
              productId,
              name: r.variant_name,
              isDefault: !r.variant_name,
              sku: r.sku ?? generateSku(),
              price: r.price,
              cost: r.cost ?? 0,
              createdAt: new Date(base + i),
            });
            if (r.barcode) barcodes.push({ organizationId: orgId, variantId, code: r.barcode });
            if (r.opening_qty && Number(r.opening_qty) > 0 && storeId) {
              inventory.push({ organizationId: orgId, storeId, variantId, quantity: r.opening_qty });
              movements.push({
                organizationId: orgId,
                storeId,
                variantId,
                type: 'OPENING',
                quantity: r.opening_qty,
                balanceAfter: r.opening_qty,
                unitCost: r.cost ?? 0,
                note: 'CSV import',
                actorId: userId,
              });
            }
          });
        }
        await tx.product.createMany({ data: products as never });
        await tx.productVariant.createMany({ data: variants as never });
        if (barcodes.length) await tx.productBarcode.createMany({ data: barcodes as never });
        if (inventory.length) {
          await tx.inventory.createMany({ data: inventory as never });
          await tx.stockMovement.createMany({ data: movements as never });
        }
        result.variantsCreated = variants.length;
        result.openingStockLines = movements.length;
        await this.audit.record(tx, {
          action: 'product.imported',
          resourceType: 'Product',
          storeId: storeId ?? null,
          after: { ...result },
        });
      },
      { timeout: 60_000 },
    );
    return result;
  }

  private async plan(file: Buffer, storeId?: string): Promise<Plan> {
    const errors: ImportError[] = [];
    const fail = (message: string): Plan => ({ rows: 0, errors: [{ row: 0, column: null, message }], products: new Map() });

    let records: string[][];
    try {
      records = parse(file, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true });
    } catch (e) {
      return fail(`The file isn't a readable CSV: ${(e as Error).message}`);
    }
    if (records.length < 2) return fail('The file has no product rows');
    const header = records[0].map((h) => h.toLowerCase());
    const unknown = header.filter((h) => !(IMPORT_COLUMNS as readonly string[]).includes(h));
    if (unknown.length) return fail(`Unknown column(s): ${unknown.join(', ')}. Use the template's header row.`);
    for (const required of ['product_name', 'price']) {
      if (!header.includes(required)) return fail(`Missing column: ${required}`);
    }
    const dataRows = records.slice(1);
    if (dataRows.length > MAX_IMPORT_ROWS) return fail(`At most ${MAX_IMPORT_ROWS} rows per file`);

    // 1. Each row on its own.
    const rows: Row[] = [];
    dataRows.forEach((cells, i) => {
      const raw = Object.fromEntries(header.map((h, c) => [h, cells[c] ?? '']));
      const parsed = rowSchema.safeParse(raw);
      if (parsed.success) rows.push({ ...parsed.data, row: i + 1 });
      else for (const issue of parsed.error.issues) {
        errors.push({ row: i + 1, column: String(issue.path[0] ?? ''), message: issue.message });
      }
    });

    // 2. Rows grouped into products.
    const products = new Map<string, Row[]>();
    for (const r of rows) {
      const key = r.product_name.toLowerCase();
      products.set(key, [...(products.get(key) ?? []), r]);
    }
    const seenSku = new Map<string, number>();
    const seenCode = new Map<string, number>();
    for (const group of products.values()) {
      const names = new Set<string>();
      for (const r of group) {
        if (group.length > 1 && !r.variant_name) {
          errors.push({ row: r.row, column: 'variant_name', message: 'Products with several rows need a variant name on each' });
        }
        const name = r.variant_name?.toLowerCase();
        if (name && names.has(name)) errors.push({ row: r.row, column: 'variant_name', message: 'Variant name repeated' });
        if (name) names.add(name);
        if (r.sku && seenSku.has(r.sku)) errors.push({ row: r.row, column: 'sku', message: `SKU also on row ${seenSku.get(r.sku)}` });
        if (r.sku) seenSku.set(r.sku, r.row);
        if (r.barcode && seenCode.has(r.barcode)) {
          errors.push({ row: r.row, column: 'barcode', message: `Barcode also on row ${seenCode.get(r.barcode)}` });
        }
        if (r.barcode) seenCode.set(r.barcode, r.row);
        if (r.opening_qty && !storeId) {
          errors.push({ row: r.row, column: 'opening_qty', message: 'Choose a store to import opening stock' });
        }
      }
    }

    // 3. Against what's already in the catalog.
    const [skuHits, codeHits, nameHits] = await Promise.all([
      seenSku.size ? this.db.productVariant.findMany({ where: { sku: { in: [...seenSku.keys()] } }, select: { sku: true } }) : [],
      seenCode.size ? this.db.productBarcode.findMany({ where: { code: { in: [...seenCode.keys()] } }, select: { code: true } }) : [],
      this.db.product.findMany({
        where: { name: { in: [...products.values()].map((g) => g[0].product_name), mode: 'insensitive' } },
        select: { name: true },
      }),
    ]);
    for (const h of skuHits) errors.push({ row: seenSku.get(h.sku)!, column: 'sku', message: `SKU ${h.sku} already exists` });
    for (const h of codeHits) errors.push({ row: seenCode.get(h.code)!, column: 'barcode', message: `Barcode ${h.code} already exists` });
    for (const h of nameHits) {
      // Import only creates products, so a second run of the same file is caught here.
      errors.push({ row: products.get(h.name.toLowerCase())![0].row, column: 'product_name', message: `${h.name} already exists` });
    }

    // 4. Opening stock needs a store the user can adjust stock in.
    if (storeId) {
      if (!(await this.db.store.findUnique({ where: { id: storeId }, select: { id: true } }))) throw notFound('Store');
      if (rows.some((r) => r.opening_qty)) assertCan('inventory.adjust', storeId);
    }

    errors.sort((a, b) => a.row - b.row);
    return { rows: dataRows.length, errors, products };
  }
}

const first = (rows: Row[], field: 'category' | 'brand' | 'unit') => rows.find((r) => r[field])?.[field] ?? null;
const unique = (values: (string | null)[]) => {
  const seen = new Map<string, string>();
  for (const v of values) if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
  return [...seen.values()];
};
