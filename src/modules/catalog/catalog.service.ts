import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type {
  addBarcodeSchema,
  BarcodeDto,
  createProductSchema,
  createVariantSchema,
  listProductsQuery,
  Paginated,
  ProductDto,
  updateProductSchema,
  updateVariantSchema,
  variantLookupQuery,
  VariantSearchItem,
  variantSearchQuery,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { config } from '../../config';
import { AuditService } from '../../common/audit.service';
import { assertCan, auth, can, holdsAnywhere } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { pageArgs, paginated } from '../../common/pagination';
import { TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';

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

/** Image keys are handed out per organization; another organization's key is rejected. */
function assertOwnImage(key: string | null | undefined) {
  if (key && !key.startsWith(`products/${auth().orgId}/`)) {
    throw new AppError('VALIDATION_ERROR', 'Upload the image again', [{ path: 'imageKey', message: 'Invalid image' }]);
  }
}

// ─── DTOs ───────────────────────────────────────────────

export const productInclude = {
  category: { select: { name: true } },
  brand: { select: { name: true } },
  variants: {
    orderBy: { createdAt: 'asc' },
    include: { barcodes: { orderBy: { createdAt: 'asc' } } },
  },
} satisfies Prisma.ProductInclude;

type ProductRow = Prisma.ProductGetPayload<{ include: typeof productInclude }>;

const barcodeDto = (b: { id: string; code: string; isInternal: boolean }): BarcodeDto => ({
  id: b.id,
  code: b.code,
  isInternal: b.isInternal,
});

function toDto(p: ProductRow): ProductDto {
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
      barcodes: v.barcodes.map(barcodeDto),
    })),
  };
}

const PRODUCT_AUDIT = ['name', 'description', 'categoryId', 'brandId', 'unit', 'trackInventory', 'imageKey', 'status'] as const;
const VARIANT_AUDIT = ['name', 'sku', 'price', 'cost', 'status'] as const;
const pick = <T extends object, K extends keyof T>(o: T, keys: readonly K[]) =>
  Object.fromEntries(keys.map((k) => [k, o[k]?.toString() ?? null]));

/** Products, variants, barcodes and POS search (PRD §5.3). Products are organization-wide. */
@Injectable()
export class CatalogService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrisma,
    private readonly audit: AuditService,
  ) {}

  // ─── Products ─────────────────────────────────────────

  async list(q: z.output<typeof listProductsQuery>): Promise<Paginated<ProductDto>> {
    const term = q.search;
    const where: Prisma.ProductWhereInput = {
      status: q.status,
      categoryId: q.categoryId,
      brandId: q.brandId,
      OR: term
        ? [
            { name: { contains: term, mode: 'insensitive' } },
            { variants: { some: { sku: { contains: term.toUpperCase() } } } },
            { variants: { some: { barcodes: { some: { code: term } } } } },
          ]
        : undefined,
    };
    const [rows, total] = await Promise.all([
      this.db.product.findMany({ where, include: productInclude, orderBy: { name: 'asc' }, ...pageArgs(q) }),
      this.db.product.count({ where }),
    ]);
    return paginated(rows.map(toDto), total, q);
  }

  async get(id: string): Promise<ProductDto> {
    return toDto(await this.findOr404(id));
  }

  async create(input: z.output<typeof createProductSchema>): Promise<ProductDto> {
    if (input.variants.some((v) => v.cost !== undefined)) this.assertCost();
    assertOwnImage(input.imageKey);
    const variants = input.variants.map((v) => ({ ...v, sku: v.sku ?? generateSku() }));
    await this.assertUnused(variants.map((v, i) => ({ path: `variants.${i}`, sku: v.sku, barcodes: v.barcodes })));
    const base = Date.now();
    const product = await this.db.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          organizationId: auth().orgId,
          name: input.name,
          description: input.description ?? null,
          categoryId: input.categoryId ?? null,
          brandId: input.brandId ?? null,
          unit: input.unit,
          trackInventory: input.trackInventory,
          imageKey: input.imageKey ?? null,
          variants: {
            // Distinct timestamps keep the variants in the order they were entered.
            create: variants.map((v, i) => ({
              name: v.name ?? null,
              isDefault: !v.name,
              sku: v.sku,
              price: v.price,
              cost: v.cost ?? 0,
              createdAt: new Date(base + i),
              barcodes: { create: v.barcodes.map((code) => ({ code })) },
            })),
          },
        },
        include: productInclude,
      });
      await this.audit.record(tx, {
        action: 'product.created',
        resourceType: 'Product',
        resourceId: created.id,
        after: { ...pick(created, PRODUCT_AUDIT), variants: created.variants.map((v) => pick(v, VARIANT_AUDIT)) },
      });
      return created;
    });
    return toDto(product);
  }

  async update(id: string, input: z.output<typeof updateProductSchema>): Promise<ProductDto> {
    const before = await this.findOr404(id);
    if (input.status && input.status !== before.status) assertCan('product.archive');
    assertOwnImage(input.imageKey);
    const after = await this.db.$transaction(async (tx) => {
      const updated = await tx.product.update({ where: { id }, data: input, include: productInclude });
      await this.audit.record(tx, {
        action: input.status && input.status !== before.status ? `product.${input.status === 'ARCHIVED' ? 'archived' : 'restored'}` : 'product.updated',
        resourceType: 'Product',
        resourceId: id,
        before: pick(before, PRODUCT_AUDIT),
        after: pick(updated, PRODUCT_AUDIT),
      });
      return updated;
    });
    return toDto(after);
  }

  // ─── Variants ─────────────────────────────────────────

  async addVariant(productId: string, input: z.output<typeof createVariantSchema>): Promise<ProductDto> {
    const product = await this.findOr404(productId);
    if (input.cost !== undefined) this.assertCost();
    if (product.variants.some((v) => !v.name)) {
      throw new AppError('VALIDATION_ERROR', 'Name the existing variant first', [
        { path: 'name', message: 'Give the existing variant a name before adding another' },
      ]);
    }
    this.assertNameFree(product, input.name);
    const sku = input.sku ?? generateSku();
    await this.assertUnused([{ path: '', sku, barcodes: input.barcodes }]);
    await this.db.$transaction(async (tx) => {
      const v = await tx.productVariant.create({
        data: {
          organizationId: product.organizationId,
          productId,
          name: input.name,
          sku,
          price: input.price,
          cost: input.cost ?? 0,
          barcodes: { create: input.barcodes.map((code) => ({ code })) },
        },
      });
      await this.audit.record(tx, {
        action: 'variant.created',
        resourceType: 'ProductVariant',
        resourceId: v.id,
        after: { productId, ...pick(v, VARIANT_AUDIT), barcodes: input.barcodes },
      });
    });
    return this.get(productId);
  }

  async updateVariant(id: string, input: z.output<typeof updateVariantSchema>): Promise<ProductDto> {
    const before = await this.findVariantOr404(id);
    const product = await this.findOr404(before.productId);
    if (input.cost !== undefined) this.assertCost();
    if (input.status && input.status !== before.status) {
      assertCan('product.archive');
      const otherActive = product.variants.some((v) => v.id !== id && v.status === 'ACTIVE');
      if (input.status === 'ARCHIVED' && !otherActive && product.status === 'ACTIVE') {
        throw new AppError('VALIDATION_ERROR', 'This is the last active variant. Archive the product instead.', [
          { path: 'status', message: 'Archive the product instead' },
        ]);
      }
    }
    if (input.name !== undefined) {
      if (input.name === null && product.variants.length > 1) {
        throw new AppError('VALIDATION_ERROR', 'Variants need names when a product has several', [
          { path: 'name', message: 'Required' },
        ]);
      }
      if (input.name) this.assertNameFree(product, input.name, id);
    }
    if (input.sku && input.sku !== before.sku) await this.assertUnused([{ path: '', sku: input.sku, barcodes: [] }]);

    await this.db.$transaction(async (tx) => {
      const after = await tx.productVariant.update({
        where: { id },
        data: { ...input, ...(input.name !== undefined && { isDefault: input.name === null }) },
      });
      await this.audit.record(tx, {
        action: 'variant.updated',
        resourceType: 'ProductVariant',
        resourceId: id,
        before: pick(before, VARIANT_AUDIT),
        after: pick(after, VARIANT_AUDIT),
      });
    });
    return this.get(before.productId);
  }

  // ─── Barcodes ─────────────────────────────────────────

  async addBarcode(variantId: string, input: z.output<typeof addBarcodeSchema>): Promise<BarcodeDto> {
    const variant = await this.findVariantOr404(variantId);
    const count = await this.db.productBarcode.count({ where: { variantId } });
    if (count >= 5) {
      throw new AppError('VALIDATION_ERROR', 'A variant can have at most 5 barcodes', [
        { path: 'code', message: 'At most 5 barcodes' },
      ]);
    }
    const code = input.code ?? generateBarcode();
    if (input.code) await this.assertUnused([{ path: '', sku: null, barcodes: [code] }]);
    const barcode = await this.db.$transaction(async (tx) => {
      const b = await tx.productBarcode.create({
        data: { organizationId: variant.organizationId, variantId, code, isInternal: !input.code },
      });
      await this.audit.record(tx, {
        action: 'barcode.added',
        resourceType: 'ProductVariant',
        resourceId: variant.id,
        after: { code, isInternal: b.isInternal },
      });
      return b;
    });
    return barcodeDto(barcode);
  }

  async removeBarcode(variantId: string, barcodeId: string): Promise<void> {
    const barcode = await this.db.productBarcode.findFirst({ where: { id: barcodeId, variantId } });
    if (!barcode) throw notFound('Barcode');
    await this.db.$transaction(async (tx) => {
      await tx.productBarcode.delete({ where: { id: barcodeId } });
      await this.audit.record(tx, {
        action: 'barcode.removed',
        resourceType: 'ProductVariant',
        resourceId: variantId,
        before: { code: barcode.code, isInternal: barcode.isInternal },
      });
    });
  }

  // ─── POS search and lookup ────────────────────────────

  async search(q: z.output<typeof variantSearchQuery>): Promise<{ data: VariantSearchItem[] }> {
    await this.assertStore(q.storeId);
    const rows = await this.db.productVariant.findMany({
      where: {
        status: 'ACTIVE',
        product: { status: 'ACTIVE' },
        OR: [
          { product: { name: { contains: q.q, mode: 'insensitive' } } },
          { name: { contains: q.q, mode: 'insensitive' } },
          { sku: { startsWith: q.q.toUpperCase() } },
          { barcodes: { some: { code: q.q } } },
        ],
      },
      include: this.searchInclude(q.storeId),
      orderBy: [{ product: { name: 'asc' } }, { createdAt: 'asc' }],
      take: q.limit,
    });
    return { data: rows.map((v) => this.searchItem(v, q.storeId)) };
  }

  async lookup(q: z.output<typeof variantLookupQuery>): Promise<VariantSearchItem> {
    await this.assertStore(q.storeId);
    const v = await this.db.productVariant.findFirst({
      where: {
        status: 'ACTIVE',
        product: { status: 'ACTIVE' },
        OR: [{ barcodes: { some: { code: q.code } } }, { sku: q.code.toUpperCase() }],
      },
      include: this.searchInclude(q.storeId),
    });
    if (!v) throw notFound('Product');
    return this.searchItem(v, q.storeId);
  }

  private searchInclude(storeId?: string) {
    return {
      product: { select: { id: true, name: true, unit: true, imageKey: true, trackInventory: true } },
      barcodes: { select: { code: true }, orderBy: { createdAt: 'asc' } },
      inventory: storeId ? { where: { storeId }, select: { quantity: true } } : false,
    } as const;
  }

  private searchItem(
    v: Prisma.ProductVariantGetPayload<{ include: ReturnType<CatalogService['searchInclude']> }> & {
      inventory?: { quantity: Prisma.Decimal }[];
    },
    storeId?: string,
  ): VariantSearchItem {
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

  /** Stock is shown only for a store the caller sells or manages stock in. */
  private async assertStore(storeId?: string) {
    if (!storeId) return;
    if (!(await this.db.store.findUnique({ where: { id: storeId }, select: { id: true } }))) throw notFound('Store');
    if (!can('pos.access', storeId) && !can('inventory.view', storeId)) {
      throw new AppError('STORE_ACCESS_DENIED', 'You do not have access to this store');
    }
  }

  // ─── Helpers ──────────────────────────────────────────

  private async findOr404(id: string): Promise<ProductRow> {
    const product = await this.db.product.findUnique({ where: { id }, include: productInclude });
    if (!product) throw notFound('Product');
    return product;
  }

  private async findVariantOr404(id: string) {
    const variant = await this.db.productVariant.findUnique({ where: { id } });
    if (!variant) throw notFound('Variant');
    return variant;
  }

  private assertCost() {
    if (!holdsAnywhere('product.view_cost')) {
      throw new AppError('FORBIDDEN', 'You do not have permission to set cost prices');
    }
  }

  private assertNameFree(product: ProductRow, name: string, exceptId?: string) {
    const taken = product.variants.some((v) => v.id !== exceptId && v.name?.toLowerCase() === name.toLowerCase());
    if (taken) throw new AppError('DUPLICATE', `${product.name} already has a variant called ${name}`, { field: 'name' });
  }

  /**
   * Friendly DUPLICATE errors naming the product that already uses a SKU or barcode.
   * The unique indexes still decide under concurrency.
   */
  async assertUnused(items: { path: string; sku: string | null; barcodes: string[] }[]) {
    const skus = items.flatMap((i) => (i.sku ? [i.sku] : []));
    const codes = items.flatMap((i) => i.barcodes);
    const [skuHits, codeHits] = await Promise.all([
      skus.length
        ? this.db.productVariant.findMany({ where: { sku: { in: skus } }, select: { sku: true, product: { select: { name: true } } } })
        : [],
      codes.length
        ? this.db.productBarcode.findMany({
            where: { code: { in: codes } },
            select: { code: true, variant: { select: { product: { select: { name: true } } } } },
          })
        : [],
    ]);
    const field = (path: string, f: string) => (path ? `${path}.${f}` : f);
    for (const hit of skuHits) {
      const item = items.find((i) => i.sku === hit.sku)!;
      throw new AppError('DUPLICATE', `SKU ${hit.sku} is already used by ${hit.product.name}`, { field: field(item.path, 'sku') });
    }
    for (const hit of codeHits) {
      const item = items.find((i) => i.barcodes.includes(hit.code))!;
      throw new AppError('DUPLICATE', `Barcode ${hit.code} is already used by ${hit.variant.product.name}`, {
        field: field(item.path, 'barcodes'),
      });
    }
  }
}
