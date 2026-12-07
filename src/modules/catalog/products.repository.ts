import { Injectable } from '@nestjs/common';
import type { Prisma, ProductBarcode, ProductVariant } from '@prisma/client';
import type { Db } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';
import { productInclude, searchInclude, type ProductRow, type SearchRow } from './catalog.dto';

/** Rows written by a CSV import, one createMany per table. */
export interface ImportRows {
  products: object[];
  variants: object[];
  barcodes: object[];
  inventory: object[];
  movements: object[];
}

/** Products, variants and barcodes. */
@Injectable()
export class ProductsRepository extends TenantRepository {
  // ─── Products ─────────────────────────────────────────

  findById(id: string): Promise<ProductRow | null> {
    return this.db.product.findUnique({ where: { id }, include: productInclude });
  }

  findPage(where: Prisma.ProductWhereInput, page: { skip: number; take: number }): Promise<[ProductRow[], number]> {
    return Promise.all([
      this.db.product.findMany({ where, include: productInclude, orderBy: { name: 'asc' }, ...page }),
      this.db.product.count({ where }),
    ]);
  }

  /** Case-insensitive match on product names. */
  findByNames(names: string[]): Promise<{ name: string }[]> {
    return this.db.product.findMany({ where: { name: { in: names, mode: 'insensitive' } }, select: { name: true } });
  }

  create(tx: Db, data: Prisma.ProductUncheckedCreateInput): Promise<ProductRow> {
    return tx.product.create({ data, include: productInclude });
  }

  update(tx: Db, id: string, data: Prisma.ProductUncheckedUpdateInput): Promise<ProductRow> {
    return tx.product.update({ where: { id }, data, include: productInclude });
  }

  // ─── Variants ─────────────────────────────────────────

  findVariantById(id: string): Promise<ProductVariant | null> {
    return this.db.productVariant.findUnique({ where: { id } });
  }

  createVariant(tx: Db, data: Prisma.ProductVariantUncheckedCreateInput): Promise<ProductVariant> {
    return tx.productVariant.create({ data });
  }

  updateVariant(tx: Db, id: string, data: Prisma.ProductVariantUncheckedUpdateInput): Promise<ProductVariant> {
    return tx.productVariant.update({ where: { id }, data });
  }

  /** Variants already using any of these SKUs, with their product's name. */
  findVariantsBySku(skus: string[]) {
    return this.db.productVariant.findMany({ where: { sku: { in: skus } }, select: { sku: true, product: { select: { name: true } } } });
  }

  // ─── Barcodes ─────────────────────────────────────────

  countBarcodes(variantId: string): Promise<number> {
    return this.db.productBarcode.count({ where: { variantId } });
  }

  findBarcode(id: string, variantId: string): Promise<ProductBarcode | null> {
    return this.db.productBarcode.findFirst({ where: { id, variantId } });
  }

  /** Barcodes already in use, with their product's name. */
  findBarcodesByCode(codes: string[]) {
    return this.db.productBarcode.findMany({
      where: { code: { in: codes } },
      select: { code: true, variant: { select: { product: { select: { name: true } } } } },
    });
  }

  createBarcode(tx: Db, data: Prisma.ProductBarcodeUncheckedCreateInput): Promise<ProductBarcode> {
    return tx.productBarcode.create({ data });
  }

  async deleteBarcode(tx: Db, id: string): Promise<void> {
    await tx.productBarcode.delete({ where: { id } });
  }

  // ─── POS search and lookup ────────────────────────────

  searchVariants(
    where: Prisma.ProductVariantWhereInput,
    storeId: string | undefined,
    page: { skip: number; take: number },
  ): Promise<SearchRow[]> {
    return this.db.productVariant.findMany({
      where,
      include: searchInclude(storeId),
      orderBy: [{ product: { name: 'asc' } }, { createdAt: 'asc' }, { id: 'asc' }],
      ...page,
    });
  }

  findVariant(where: Prisma.ProductVariantWhereInput, storeId: string | undefined): Promise<SearchRow | null> {
    return this.db.productVariant.findFirst({ where, include: searchInclude(storeId) });
  }

  // ─── CSV import ───────────────────────────────────────

  /** Opening stock (inventory + OPENING movements) is written here too, so an import is one transaction. */
  async createImported(tx: Db, rows: ImportRows): Promise<void> {
    await tx.product.createMany({ data: rows.products as never });
    await tx.productVariant.createMany({ data: rows.variants as never });
    if (rows.barcodes.length) await tx.productBarcode.createMany({ data: rows.barcodes as never });
    if (rows.inventory.length) {
      await tx.inventory.createMany({ data: rows.inventory as never });
      await tx.stockMovement.createMany({ data: rows.movements as never });
    }
  }
}
