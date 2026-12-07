import { z } from 'zod';
import { blankAsUndefined, id, money, optionalText, pagination, recordStatus, text } from './common';
import type { RecordStatus } from '../enums';

// Catalog contracts: Technical Plan Part 2 §7.3 (Catalog, Product import) and §7.4.

// ─── Categories and brands ──────────────────────────────

export const createNamedSchema = z.object({ name: text(60) });
export const updateNamedSchema = z.object({ name: text(60).optional(), status: recordStatus.optional() }).strict();
export const listNamedQuery = z.object({ status: recordStatus.optional() });

/** A category or a brand. */
export interface NamedDto {
  id: string;
  name: string;
  status: RecordStatus;
  productCount: number;
}

// ─── Products and variants ──────────────────────────────

/** Stored upper-case so typed lookups match regardless of case. Blank = generated (P2). */
export const sku = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._/-]{0,39}$/, 'Up to 40 letters, numbers, dot, dash, slash or underscore');

export const barcode = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z.-]{4,32}$/, '4–32 letters or numbers');

/** Integer or decimal quantity, e.g. "12" or "1.5". */
export const quantity = z.string().trim().regex(/^\d{1,9}(\.\d{1,3})?$/, 'Enter a quantity, e.g. 12');

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
/** Keys handed out by POST /uploads/product-image: products/<orgId>/<uuid>.<ext> */
export const imageKey = z.string().regex(/^products\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp)$/, 'Invalid image');

const variantFields = {
  sku: blankAsUndefined(sku),
  price: money,
  cost: blankAsUndefined(money),
};

export const variantInputSchema = z.object({
  name: optionalText(60),
  ...variantFields,
  barcodes: z.array(barcode).max(5, 'At most 5 barcodes').default([]),
});
export type VariantInput = z.input<typeof variantInputSchema>;

export const createProductSchema = z
  .object({
    name: text(120),
    description: optionalText(1000),
    categoryId: id.nullable().optional(),
    brandId: id.nullable().optional(),
    unit: text(20).default('pcs'),
    trackInventory: z.boolean().default(true),
    imageKey: imageKey.nullable().optional(),
    variants: z.array(variantInputSchema).min(1, 'Add at least one variant').max(100),
  })
  .superRefine((p, ctx) => {
    const issue = (i: number, field: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: ['variants', i, field], message });
    if (p.variants.length > 1) {
      p.variants.forEach((v, i) => v.name || issue(i, 'name', 'Name each variant'));
    }
    // Report each repeat on the row where it appears again.
    const names = new Set<string>();
    const skus = new Set<string>();
    const codes = new Set<string>();
    p.variants.forEach((v, i) => {
      const name = v.name?.toLowerCase();
      if (name && names.has(name)) issue(i, 'name', 'Variant names must be different');
      if (v.sku && skus.has(v.sku)) issue(i, 'sku', 'SKU is used twice');
      for (const c of v.barcodes) if (codes.has(c)) issue(i, 'barcodes', `Barcode ${c} is used twice`);
      if (name) names.add(name);
      if (v.sku) skus.add(v.sku);
      v.barcodes.forEach((c) => codes.add(c));
    });
  });
export type CreateProductInput = z.input<typeof createProductSchema>;

/** Variants are changed through their own endpoints. */
export const updateProductSchema = z
  .object({
    name: text(120).optional(),
    description: optionalText(1000),
    categoryId: id.nullable().optional(),
    brandId: id.nullable().optional(),
    unit: text(20).optional(),
    trackInventory: z.boolean().optional(),
    imageKey: imageKey.nullable().optional(),
    status: recordStatus.optional(),
  })
  .strict();
export type UpdateProductInput = z.input<typeof updateProductSchema>;

/** Adding a variant to an existing product: the product then has several, so it needs a name. */
export const createVariantSchema = z.object({
  name: text(60),
  ...variantFields,
  barcodes: z.array(barcode).max(5, 'At most 5 barcodes').default([]),
});
export type CreateVariantInput = z.input<typeof createVariantSchema>;

export const updateVariantSchema = z
  .object({
    name: optionalText(60),
    sku: sku.optional(),
    price: money.optional(),
    cost: money.optional(),
    status: recordStatus.optional(),
  })
  .strict();
export type UpdateVariantInput = z.input<typeof updateVariantSchema>;

export const addBarcodeSchema = z.object({ code: blankAsUndefined(barcode) });

export const listProductsQuery = pagination.extend({
  search: z.string().trim().max(100).optional(),
  categoryId: id.optional(),
  brandId: id.optional(),
  status: recordStatus.optional(),
});

export interface BarcodeDto {
  id: string;
  code: string;
  isInternal: boolean;
}

export interface VariantDto {
  id: string;
  name: string | null;
  sku: string;
  price: string;
  /** Null without product.view_cost. */
  cost: string | null;
  isDefault: boolean;
  status: RecordStatus;
  barcodes: BarcodeDto[];
}

export interface ProductDto {
  id: string;
  name: string;
  description: string | null;
  categoryId: string | null;
  categoryName: string | null;
  brandId: string | null;
  brandName: string | null;
  unit: string;
  imageKey: string | null;
  imageUrl: string | null;
  trackInventory: boolean;
  status: RecordStatus;
  createdAt: string;
  updatedAt: string;
  variants: VariantDto[];
}

// ─── POS search and lookup ──────────────────────────────

/** Search by text, browse a category (POS grid), or both. With neither, lists every active item. */
export const variantSearchQuery = z.object({
  q: blankAsUndefined(z.string().trim().max(100)),
  categoryId: id.optional(),
  storeId: id.optional(),
  limit: z.coerce.number().int().min(1).max(60).default(20),
  page: z.coerce.number().int().min(1).default(1),
});
export const variantLookupQuery = z.object({ code: z.string().trim().min(1).max(40), storeId: id.optional() });

export interface VariantSearchResult {
  data: VariantSearchItem[];
  /** More items after this page. */
  hasMore: boolean;
}

export interface VariantSearchItem {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string | null;
  sku: string;
  barcodes: string[];
  price: string;
  unit: string;
  imageUrl: string | null;
  trackInventory: boolean;
  /** Current cost, for prefilling stock receipts. Null without product.view_cost. */
  cost: string | null;
  /** Stock in storeId, when given. */
  quantity?: string;
}

// ─── Uploads ────────────────────────────────────────────

export const productImageUploadSchema = z.object({
  contentType: z.enum(IMAGE_TYPES),
  size: z.number().int().positive().max(MAX_IMAGE_BYTES, 'Images can be up to 2 MB'),
});

export interface UploadDto {
  uploadUrl: string;
  imageKey: string;
  imageUrl: string;
  expiresIn: number;
}

// ─── CSV import ─────────────────────────────────────────

export const IMPORT_COLUMNS = [
  'product_name',
  'variant_name',
  'sku',
  'barcode',
  'price',
  'cost',
  'category',
  'brand',
  'unit',
  'opening_qty',
] as const;
export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

export const importQuery = z.object({
  mode: z.enum(['validate', 'commit']),
  storeId: blankAsUndefined(id),
});

export interface ImportError {
  /** 1-based data row (the header is row 0); 0 for file-level errors. */
  row: number;
  column: string | null;
  message: string;
}

export interface ImportPreviewProduct {
  name: string;
  category: string | null;
  brand: string | null;
  variants: { name: string | null; sku: string | null; barcode: string | null; price: string; openingQty: string | null }[];
}

export interface ImportValidateResult {
  rows: number;
  validRows: number;
  products: number;
  errors: ImportError[];
  preview: ImportPreviewProduct[];
}

export interface ImportCommitResult {
  productsCreated: number;
  variantsCreated: number;
  categoriesCreated: number;
  brandsCreated: number;
  openingStockLines: number;
}
