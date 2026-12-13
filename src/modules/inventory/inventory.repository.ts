import { Injectable } from '@nestjs/common';
import { Prisma, type InventoryReceipt } from '@prisma/client';
import type { Db } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';
import {
  movementInclude,
  receiptInclude,
  stockVariantSelect,
  type InventoryListQueryDto,
  type InventoryRow,
  type MovementRow,
  type ReceiptRow,
} from './inventory.dto';

type Page = { skip: number; take: number };

@Injectable()
export class InventoryRepository extends TenantRepository {
  findStore(id: string): Promise<{ id: string; status: string } | null> {
    return this.db.store.findUnique({ where: { id }, select: { id: true, status: true } });
  }

  findVariants(ids: string[]) {
    return this.db.productVariant.findMany({ where: { id: { in: ids } }, select: stockVariantSelect });
  }

  async allowsNegativeStock(tx: Db, orgId: string): Promise<boolean> {
    const org = await tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: { allowNegativeStock: true } });
    return org.allowNegativeStock;
  }

  findRequest(idempotencyKey: string): Promise<{ requestHash: string; resultIds: string[] } | null> {
    return this.db.inventoryRequest.findFirst({ where: { idempotencyKey }, select: { requestHash: true, resultIds: true } });
  }

  async createRequest(tx: Db, data: Prisma.InventoryRequestUncheckedCreateInput): Promise<void> {
    await tx.inventoryRequest.create({ data });
  }

  /** The receipt, then its items. */
  async createReceipt(
    tx: Db,
    data: Prisma.InventoryReceiptUncheckedCreateInput,
    items: Omit<Prisma.InventoryReceiptItemCreateManyInput, 'receiptId'>[],
  ): Promise<InventoryReceipt> {
    const receipt = await tx.inventoryReceipt.create({ data });
    await tx.inventoryReceiptItem.createMany({ data: items.map((i) => ({ ...i, receiptId: receipt.id })) });
    return receipt;
  }

  updateVariantCost(tx: Db, id: string, cost: string) {
    return tx.productVariant.update({ where: { id }, data: { cost } });
  }

  findInventory(tx: Db, storeId: string, variantId: string) {
    return tx.inventory.findUnique({ where: { storeId_variantId: { storeId, variantId } } });
  }

  upsertThreshold(tx: Db, orgId: string, storeId: string, variantId: string, lowStockThreshold: string | null) {
    return tx.inventory.upsert({
      where: { storeId_variantId: { storeId, variantId } },
      create: { organizationId: orgId, storeId, variantId, lowStockThreshold },
      update: { lowStockThreshold },
    });
  }

  /** Every tracked variant in the store, including ones that never had stock (quantity 0). Raw SQL: orgId is explicit. */
  listInventory(orgId: string, q: InventoryListQueryDto): Promise<InventoryRow[]> {
    const term = q.search ? `%${q.search.replace(/[\\%_]/g, '\\$&')}%` : null;
    return this.db.$queryRaw<InventoryRow[]>`
      SELECT v.id AS "variantId", p.id AS "productId", v.sku, p.name AS "productName", v.name AS "variantName", p.unit, v.cost,
             COALESCE(i.quantity, 0) AS quantity, i."lowStockThreshold", count(*) OVER () AS total
      FROM "ProductVariant" v
      JOIN "Product" p ON p.id = v."productId" AND p."organizationId" = v."organizationId"
      LEFT JOIN "Inventory" i ON i."variantId" = v.id AND i."storeId" = ${q.storeId}::uuid AND i."organizationId" = v."organizationId"
      WHERE v."organizationId" = ${orgId}::uuid
        AND p."trackInventory"
        AND ((v.status = 'ACTIVE' AND p.status = 'ACTIVE') OR COALESCE(i.quantity, 0) <> 0)
        ${
          term
            ? Prisma.sql`AND (p.name ILIKE ${term} OR v.name ILIKE ${term} OR v.sku LIKE ${q.search!.toUpperCase().replace(/[\\%_]/g, '\\$&') + '%'}
                 OR EXISTS (SELECT 1 FROM "ProductBarcode" b WHERE b."variantId" = v.id AND b."organizationId" = v."organizationId" AND b.code = ${q.search}))`
            : Prisma.empty
        }
        ${q.lowStock ? Prisma.sql`AND i."lowStockThreshold" IS NOT NULL AND i.quantity <= i."lowStockThreshold"` : Prisma.empty}
      ORDER BY p.name, v."createdAt", v.id
      LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`;
  }

  findMovementsPage(where: Prisma.StockMovementWhereInput, page: Page): Promise<[MovementRow[], number]> {
    return Promise.all([
      this.db.stockMovement.findMany({ where, include: movementInclude, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...page }),
      this.db.stockMovement.count({ where }),
    ]);
  }

  findMovements(ids: string[]): Promise<MovementRow[]> {
    return this.db.stockMovement.findMany({ where: { id: { in: ids } }, include: movementInclude });
  }

  findReceiptsPage(where: Prisma.InventoryReceiptWhereInput, page: Page): Promise<[ReceiptRow[], number]> {
    return Promise.all([
      this.db.inventoryReceipt.findMany({ where, include: receiptInclude, orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], ...page }),
      this.db.inventoryReceipt.count({ where }),
    ]);
  }

  findReceipt(id: string): Promise<ReceiptRow | null> {
    return this.db.inventoryReceipt.findUnique({ where: { id }, include: receiptInclude });
  }
}
