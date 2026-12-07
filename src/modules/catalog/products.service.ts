import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Paginated } from '@zawyehtoo/shared';
import { AuditService } from '../../common/audit.service';
import { assertCan, auth, can, holdsAnywhere } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { pageArgs, paginated } from '../../common/pagination';
import { StoresService } from '../stores/stores.service';
import {
  generateBarcode,
  generateSku,
  toBarcodeDto,
  toProductDto,
  toVariantSearchItem,
  type AddBarcodeDto,
  type BarcodeDto,
  type CreateProductDto,
  type CreateVariantDto,
  type ListProductsQueryDto,
  type ProductDto,
  type ProductRow,
  type UpdateProductDto,
  type UpdateVariantDto,
  type VariantLookupQueryDto,
  type VariantSearchItem,
  type VariantSearchQueryDto,
  type VariantSearchResult,
} from './catalog.dto';
import { ProductsRepository } from './products.repository';

/** Image keys are handed out per organization; another organization's key is rejected. */
function assertOwnImage(key: string | null | undefined) {
  if (key && !key.startsWith(`products/${auth().orgId}/`)) {
    throw new AppError('VALIDATION_ERROR', 'Upload the image again', [{ path: 'imageKey', message: 'Invalid image' }]);
  }
}

const PRODUCT_AUDIT = ['name', 'description', 'categoryId', 'brandId', 'unit', 'trackInventory', 'imageKey', 'status'] as const;
const VARIANT_AUDIT = ['name', 'sku', 'price', 'cost', 'status'] as const;
const pick = <T extends object, K extends keyof T>(o: T, keys: readonly K[]) =>
  Object.fromEntries(keys.map((k) => [k, o[k]?.toString() ?? null]));

/** Products, variants, barcodes and POS search (PRD §5.3). Products are organization-wide. */
@Injectable()
export class ProductsService {
  constructor(
    private readonly products: ProductsRepository,
    private readonly stores: StoresService,
    private readonly audit: AuditService,
  ) {}

  // ─── Products ─────────────────────────────────────────

  async list(q: ListProductsQueryDto): Promise<Paginated<ProductDto>> {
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
    const [rows, total] = await this.products.findPage(where, pageArgs(q));
    return paginated(rows.map(toProductDto), total, q);
  }

  async get(id: string): Promise<ProductDto> {
    return toProductDto(await this.findOr404(id));
  }

  async create(input: CreateProductDto): Promise<ProductDto> {
    if (input.variants.some((v) => v.cost !== undefined)) this.assertCost();
    assertOwnImage(input.imageKey);
    const variants = input.variants.map((v) => ({ ...v, sku: v.sku ?? generateSku() }));
    await this.assertUnused(variants.map((v, i) => ({ path: `variants.${i}`, sku: v.sku, barcodes: v.barcodes })));
    const base = Date.now();
    const product = await this.products.transaction(async (tx) => {
      const created = await this.products.create(tx, {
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
      });
      await this.audit.record(tx, {
        action: 'product.created',
        resourceType: 'Product',
        resourceId: created.id,
        after: { ...pick(created, PRODUCT_AUDIT), variants: created.variants.map((v) => pick(v, VARIANT_AUDIT)) },
      });
      return created;
    });
    return toProductDto(product);
  }

  async update(id: string, input: UpdateProductDto): Promise<ProductDto> {
    const before = await this.findOr404(id);
    if (input.status && input.status !== before.status) assertCan('product.archive');
    assertOwnImage(input.imageKey);
    const after = await this.products.transaction(async (tx) => {
      const updated = await this.products.update(tx, id, input);
      await this.audit.record(tx, {
        action: input.status && input.status !== before.status ? `product.${input.status === 'ARCHIVED' ? 'archived' : 'restored'}` : 'product.updated',
        resourceType: 'Product',
        resourceId: id,
        before: pick(before, PRODUCT_AUDIT),
        after: pick(updated, PRODUCT_AUDIT),
      });
      return updated;
    });
    return toProductDto(after);
  }

  // ─── Variants ─────────────────────────────────────────

  async addVariant(productId: string, input: CreateVariantDto): Promise<ProductDto> {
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
    await this.products.transaction(async (tx) => {
      const v = await this.products.createVariant(tx, {
        organizationId: product.organizationId,
        productId,
        name: input.name,
        sku,
        price: input.price,
        cost: input.cost ?? 0,
        barcodes: { create: input.barcodes.map((code) => ({ code })) },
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

  async updateVariant(id: string, input: UpdateVariantDto): Promise<ProductDto> {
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

    await this.products.transaction(async (tx) => {
      const after = await this.products.updateVariant(tx, id, {
        ...input,
        ...(input.name !== undefined && { isDefault: input.name === null }),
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

  async addBarcode(variantId: string, input: AddBarcodeDto): Promise<BarcodeDto> {
    const variant = await this.findVariantOr404(variantId);
    const count = await this.products.countBarcodes(variantId);
    if (count >= 5) {
      throw new AppError('VALIDATION_ERROR', 'A variant can have at most 5 barcodes', [
        { path: 'code', message: 'At most 5 barcodes' },
      ]);
    }
    const code = input.code ?? generateBarcode();
    if (input.code) await this.assertUnused([{ path: '', sku: null, barcodes: [code] }]);
    const barcode = await this.products.transaction(async (tx) => {
      const b = await this.products.createBarcode(tx, {
        organizationId: variant.organizationId,
        variantId,
        code,
        isInternal: !input.code,
      });
      await this.audit.record(tx, {
        action: 'barcode.added',
        resourceType: 'ProductVariant',
        resourceId: variant.id,
        after: { code, isInternal: b.isInternal },
      });
      return b;
    });
    return toBarcodeDto(barcode);
  }

  async removeBarcode(variantId: string, barcodeId: string): Promise<void> {
    const barcode = await this.products.findBarcode(barcodeId, variantId);
    if (!barcode) throw notFound('Barcode');
    await this.products.transaction(async (tx) => {
      await this.products.deleteBarcode(tx, barcodeId);
      await this.audit.record(tx, {
        action: 'barcode.removed',
        resourceType: 'ProductVariant',
        resourceId: variantId,
        before: { code: barcode.code, isInternal: barcode.isInternal },
      });
    });
  }

  // ─── POS search and lookup ────────────────────────────

  async search(q: VariantSearchQueryDto): Promise<VariantSearchResult> {
    await this.assertStore(q.storeId);
    const rows = await this.products.searchVariants(
      {
        status: 'ACTIVE',
        product: { status: 'ACTIVE', categoryId: q.categoryId },
        OR: q.q
          ? [
              { product: { name: { contains: q.q, mode: 'insensitive' } } },
              { name: { contains: q.q, mode: 'insensitive' } },
              { sku: { startsWith: q.q.toUpperCase() } },
              { barcodes: { some: { code: q.q } } },
            ]
          : undefined,
      },
      q.storeId,
      {
        skip: (q.page - 1) * q.limit,
        take: q.limit + 1, // one extra tells us whether there's another page
      },
    );
    return { data: rows.slice(0, q.limit).map((v) => toVariantSearchItem(v, q.storeId)), hasMore: rows.length > q.limit };
  }

  async lookup(q: VariantLookupQueryDto): Promise<VariantSearchItem> {
    await this.assertStore(q.storeId);
    const v = await this.products.findVariant(
      {
        status: 'ACTIVE',
        product: { status: 'ACTIVE' },
        OR: [{ barcodes: { some: { code: q.code } } }, { sku: q.code.toUpperCase() }],
      },
      q.storeId,
    );
    if (!v) throw notFound('Product');
    return toVariantSearchItem(v, q.storeId);
  }

  /** Stock is shown only for a store the caller sells or manages stock in. */
  private async assertStore(storeId?: string) {
    if (!storeId) return;
    await this.stores.findOr404(storeId);
    if (!can('pos.access', storeId) && !can('inventory.view', storeId)) {
      throw new AppError('STORE_ACCESS_DENIED', 'You do not have access to this store');
    }
  }

  // ─── Helpers ──────────────────────────────────────────

  private async findOr404(id: string): Promise<ProductRow> {
    const product = await this.products.findById(id);
    if (!product) throw notFound('Product');
    return product;
  }

  private async findVariantOr404(id: string) {
    const variant = await this.products.findVariantById(id);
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
      skus.length ? this.products.findVariantsBySku(skus) : [],
      codes.length ? this.products.findBarcodesByCode(codes) : [],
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
