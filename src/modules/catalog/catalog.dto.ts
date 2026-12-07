import { randomInt } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  addBarcodeSchema,
  createNamedSchema,
  createProductSchema,
  createVariantSchema,
  importQuery,
  listNamedQuery,
  listProductsQuery,
  productImageUploadSchema,
  updateNamedSchema,
  updateProductSchema,
  updateVariantSchema,
  variantLookupQuery,
  variantSearchQuery,
  type BarcodeDto,
  type ImportCommitResult,
  type ImportValidateResult,
  type NamedDto,
  type ProductDto,
  type UploadDto,
  type VariantSearchItem,
  type VariantSearchResult,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { config } from '../../config';
import { holdsAnywhere } from '../../common/context';

export {
  addBarcodeSchema,
  createNamedSchema,
  createProductSchema,
  createVariantSchema,
  importQuery,
  listNamedQuery,
  listProductsQuery,
  productImageUploadSchema,
  updateNamedSchema,
  updateProductSchema,
  updateVariantSchema,
  variantLookupQuery,
  variantSearchQuery,
};
export type ListNamedQueryDto = z.output<typeof listNamedQuery>;
export type CreateNamedDto = z.output<typeof createNamedSchema>;
export type UpdateNamedDto = z.output<typeof updateNamedSchema>;
export type ListProductsQueryDto = z.output<typeof listProductsQuery>;
export type CreateProductDto = z.output<typeof createProductSchema>;
export type UpdateProductDto = z.output<typeof updateProductSchema>;
export type CreateVariantDto = z.output<typeof createVariantSchema>;
export type UpdateVariantDto = z.output<typeof updateVariantSchema>;
export type AddBarcodeDto = z.output<typeof addBarcodeSchema>;
export type VariantSearchQueryDto = z.output<typeof variantSearchQuery>;
export type VariantLookupQueryDto = z.output<typeof variantLookupQuery>;
export type ImportQueryDto = z.output<typeof importQuery>;
export type ProductImageUploadDto = z.output<typeof productImageUploadSchema>;
export type {
  BarcodeDto,
  ImportCommitResult,
  ImportValidateResult,
  NamedDto,
  ProductDto,
  UploadDto,
  VariantSearchItem,
  VariantSearchResult,
};

// ─── Codes ──────────────────────────────────────────────

const SKU_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I

/**
 * 8 random characters (P2). ~10^12 combinations, so a clash is left to the unique index,
 * which reports DUPLICATE and the user saves again.
 */
export const generateSku = () => Array.from({ length: 8 }, () => SKU_CHARS[randomInt(SKU_CHARS.length)]).join('');

export function ean13CheckDigit(first12: string): number {
  const sum = [...first12].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10;
}

/** Internal EAN-13 in the GS1 in-store range "20" (P3). Same clash handling as SKUs. */
export function generateBarcode(): string {
  const body = `20${String(randomInt(10_000_000_000)).padStart(10, '0')}`;
  return `${body}${ean13CheckDigit(body)}`;
}

export const imageUrl = (key: string | null) => (key && config.S3_PUBLIC_URL ? `${config.S3_PUBLIC_URL}/${key}` : null);

// ─── Categories and brands ──────────────────────────────

export type NameKind = 'category' | 'brand';

export const namedInclude = { _count: { select: { products: true } } } as const satisfies Prisma.CategoryInclude;

export type NamedRow = Prisma.CategoryGetPayload<{ include: typeof namedInclude }>;

export const toNamedDto = (r: NamedRow): NamedDto => ({
  id: r.id,
  name: r.name,
  status: r.status,
  productCount: r._count.products,
});

// ─── Products ───────────────────────────────────────────

export const productInclude = {
  category: { select: { name: true } },
  brand: { select: { name: true } },
  variants: {
    orderBy: { createdAt: 'asc' },
    include: { barcodes: { orderBy: { createdAt: 'asc' } } },
  },
} satisfies Prisma.ProductInclude;

export type ProductRow = Prisma.ProductGetPayload<{ include: typeof productInclude }>;

export const toBarcodeDto = (b: { id: string; code: string; isInternal: boolean }): BarcodeDto => ({
  id: b.id,
  code: b.code,
  isInternal: b.isInternal,
});

export function toProductDto(p: ProductRow): ProductDto {
  const showCost = holdsAnywhere('product.view_cost');
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    categoryId: p.categoryId,
    categoryName: p.category?.name ?? null,
    brandId: p.brandId,
    brandName: p.brand?.name ?? null,
    unit: p.unit,
    imageKey: p.imageKey,
    imageUrl: imageUrl(p.imageKey),
    trackInventory: p.trackInventory,
    status: p.status,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    variants: p.variants.map((v) => ({
      id: v.id,
      name: v.name,
      sku: v.sku,
      price: v.price.toString(),
      cost: showCost ? v.cost.toString() : null,
      isDefault: v.isDefault,
      status: v.status,
      barcodes: v.barcodes.map(toBarcodeDto),
    })),
  };
}

// ─── POS search and lookup ──────────────────────────────

export function searchInclude(storeId?: string) {
  return {
    product: { select: { id: true, name: true, unit: true, imageKey: true, trackInventory: true } },
    barcodes: { select: { code: true }, orderBy: { createdAt: 'asc' } },
    inventory: storeId ? { where: { storeId }, select: { quantity: true } } : false,
  } as const;
}

export type SearchRow = Prisma.ProductVariantGetPayload<{ include: ReturnType<typeof searchInclude> }> & {
  inventory?: { quantity: Prisma.Decimal }[];
};

export function toVariantSearchItem(v: SearchRow, storeId?: string): VariantSearchItem {
  return {
    variantId: v.id,
    productId: v.product.id,
    productName: v.product.name,
    variantName: v.name,
    sku: v.sku,
    barcodes: v.barcodes.map((b) => b.code),
    price: v.price.toString(),
    unit: v.product.unit,
    imageUrl: imageUrl(v.product.imageKey),
    trackInventory: v.product.trackInventory,
    cost: holdsAnywhere('product.view_cost') ? v.cost.toString() : null,
    ...(storeId && { quantity: v.inventory?.[0]?.quantity.toString() ?? '0' }),
  };
}
