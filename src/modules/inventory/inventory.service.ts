import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  adjustStockSchema,
  InventoryItemDto,
  inventoryListQuery,
  movementsQuery,
  openingStockSchema,
  Paginated,
  PermissionKey,
  ReceiptDto,
  receiptsQuery,
  receiveStockSchema,
  StockMovementDto,
  thresholdSchema,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { assertCan, auth, holdsAnywhere, storeFilter } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { pageArgs, paginated } from '../../common/pagination';
import { TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';
import { moveStock, type StockContext } from './ledger';

type Out<T extends z.ZodType> = z.output<T>;

const variantRef = { select: { id: true, sku: true, name: true, product: { select: { name: true } } } } as const;
const movementInclude = {
  store: { select: { id: true, code: true, name: true } },
  variant: variantRef,
  actor: { select: { id: true, name: true } },
  sale: { select: { id: true, number: true } },
} as const;
const receiptInclude = {
  store: { select: { id: true, code: true, name: true } },
  receivedBy: { select: { id: true, name: true } },
  items: { include: { variant: variantRef }, orderBy: [{ variant: { product: { name: 'asc' } } }, { id: 'asc' }] },
} satisfies Prisma.InventoryReceiptInclude;

type MovementRow = Prisma.StockMovementGetPayload<{ include: typeof movementInclude }>;
type ReceiptRow = Prisma.InventoryReceiptGetPayload<{ include: typeof receiptInclude }>;
type VariantRefRow = Prisma.ProductVariantGetPayload<typeof variantRef>;

const ref = (v: VariantRefRow) => ({ id: v.id, sku: v.sku, productName: v.product.name, variantName: v.name });
const showCost = () => holdsAnywhere('product.view_cost');

@Injectable()
export class InventoryService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrisma,
    private readonly audit: AuditService,
  ) {}

  // ─── Writes ───────────────────────────────────────────

  async opening(input: Out<typeof openingStockSchema>): Promise<{ movements: StockMovementDto[] }> {
    const storeId = await this.writableStore(input.storeId, 'inventory.adjust');
    const variants = await this.trackedVariants(input.lines.map((l) => l.variantId), 'lines');
    const ids = await this.db.$transaction(async (tx) => {
      const ids = await moveStock(
        tx as never,
        await this.stockContext(tx, storeId),
        input.lines.map((l) => {
          const v = variants.get(l.variantId)!;
          return { variantId: v.id, label: v.label, delta: Number(l.quantity), type: 'OPENING', unitCost: v.cost, mustBeFirst: true };
        }),
      );
      await this.audit.record(tx, {
        action: 'inventory.opening',
        resourceType: 'Store',
        resourceId: storeId,
        storeId,
        after: { lines: input.lines },
      });
      return ids;
    });
    return { movements: await this.movementsById(ids) };
  }

  async receive(input: Out<typeof receiveStockSchema>): Promise<ReceiptDto> {
    const storeId = await this.writableStore(input.storeId, 'inventory.receive');
    const variants = await this.trackedVariants(input.items.map((l) => l.variantId), 'items');
    const { orgId, userId } = auth();
    const receiptId = await this.db.$transaction(async (tx) => {
      const receipt = await tx.inventoryReceipt.create({
        data: {
          organizationId: orgId,
          storeId,
          supplierName: input.supplierName ?? null,
          reference: input.reference ?? null,
          note: input.note ?? null,
          receivedById: userId,
        },
      });
      await tx.inventoryReceiptItem.createMany({
        data: input.items.map((i) => ({ organizationId: orgId, receiptId: receipt.id, variantId: i.variantId, quantity: i.quantity, unitCost: i.unitCost })),
      });
      await moveStock(
        tx as never,
        await this.stockContext(tx, storeId),
        input.items.map((i) => ({
          variantId: i.variantId,
          label: variants.get(i.variantId)!.label,
          delta: Number(i.quantity),
          type: 'RECEIVE',
          unitCost: i.unitCost,
          receiptId: receipt.id,
        })),
      );
      // PRD §5.6: the variant's cost becomes the last received unit cost.
      for (const i of input.items) {
        if (!variants.get(i.variantId)!.cost.equals(i.unitCost)) {
          await tx.productVariant.update({ where: { id: i.variantId }, data: { cost: i.unitCost } });
        }
      }
      await this.audit.record(tx, {
        action: 'inventory.received',
        resourceType: 'InventoryReceipt',
        resourceId: receipt.id,
        storeId,
        after: { supplierName: input.supplierName, reference: input.reference, items: input.items },
      });
      return receipt.id;
    });
    return this.receipt(receiptId);
  }

  async adjust(input: Out<typeof adjustStockSchema>): Promise<{ movements: StockMovementDto[] }> {
    const storeId = await this.writableStore(input.storeId, 'inventory.adjust');
    const variants = await this.trackedVariants(input.lines.map((l) => l.variantId), 'lines');
    const ids = await this.db.$transaction(async (tx) => {
      const ids = await moveStock(
        tx as never,
        await this.stockContext(tx, storeId),
        input.lines.map((l) => {
          const v = variants.get(l.variantId)!;
          const delta = Number(l.quantityChange);
          return {
            variantId: v.id,
            label: v.label,
            delta,
            type: delta > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
            unitCost: v.cost,
            reason: input.reason,
            note: input.note,
          };
        }),
      );
      await this.audit.record(tx, {
        action: 'inventory.adjusted',
        resourceType: 'Store',
        resourceId: storeId,
        storeId,
        after: { reason: input.reason, note: input.note, lines: input.lines },
      });
      return ids;
    });
    return { movements: await this.movementsById(ids) };
  }

  async setThreshold(input: Out<typeof thresholdSchema>): Promise<{ lowStockThreshold: string | null }> {
    const storeId = await this.writableStore(input.storeId, 'inventory.adjust');
    await this.trackedVariants([input.variantId], 'variantId');
    const { orgId } = auth();
    return this.db.$transaction(async (tx) => {
      const before = await tx.inventory.findUnique({ where: { storeId_variantId: { storeId, variantId: input.variantId } } });
      const row = await tx.inventory.upsert({
        where: { storeId_variantId: { storeId, variantId: input.variantId } },
        create: { organizationId: orgId, storeId, variantId: input.variantId, lowStockThreshold: input.lowStockThreshold },
        update: { lowStockThreshold: input.lowStockThreshold },
      });
      await this.audit.record(tx, {
        action: 'inventory.threshold_set',
        resourceType: 'ProductVariant',
        resourceId: input.variantId,
        storeId,
        before: { lowStockThreshold: before?.lowStockThreshold?.toString() ?? null },
        after: { lowStockThreshold: input.lowStockThreshold },
      });
      return { lowStockThreshold: row.lowStockThreshold?.toString() ?? null };
    });
  }

  // ─── Reads ────────────────────────────────────────────

  /** Every tracked variant in the store, including ones that never had stock (quantity 0). */
  async list(q: Out<typeof inventoryListQuery>): Promise<Paginated<InventoryItemDto>> {
    await this.readableStore(q.storeId);
    const { orgId } = auth();
    const term = q.search ? `%${q.search.replace(/[\\%_]/g, '\\$&')}%` : null;
    const rows = await this.db.$queryRaw<
      {
        variantId: string;
        productId: string;
        sku: string;
        productName: string;
        variantName: string | null;
        unit: string;
        cost: Prisma.Decimal;
        quantity: Prisma.Decimal;
        lowStockThreshold: Prisma.Decimal | null;
        total: bigint;
      }[]
    >`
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
    const cost = showCost();
    return paginated(
      rows.map((r) => ({
        variantId: r.variantId,
        productId: r.productId,
        sku: r.sku,
        productName: r.productName,
        variantName: r.variantName,
        unit: r.unit,
        quantity: r.quantity.toString(),
        lowStockThreshold: r.lowStockThreshold?.toString() ?? null,
        status: r.quantity.lte(0) ? 'OUT' : r.lowStockThreshold && r.quantity.lte(r.lowStockThreshold) ? 'LOW' : 'OK',
        cost: cost ? r.cost.toString() : null,
        value: cost ? r.quantity.mul(r.cost).toFixed(2) : null,
      })),
      Number(rows[0]?.total ?? 0),
      q,
    );
  }

  async movements(q: Out<typeof movementsQuery>): Promise<Paginated<StockMovementDto>> {
    if (q.storeId) await this.readableStore(q.storeId);
    const where: Prisma.StockMovementWhereInput = {
      storeId: q.storeId ?? storeFilter('inventory.view'),
      variantId: q.variantId,
      type: q.type,
      createdAt: { gte: q.from, lt: q.to },
    };
    const [rows, total] = await Promise.all([
      this.db.stockMovement.findMany({ where, include: movementInclude, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...pageArgs(q) }),
      this.db.stockMovement.count({ where }),
    ]);
    return paginated(rows.map((m) => this.movementDto(m)), total, q);
  }

  async receipts(q: Out<typeof receiptsQuery>): Promise<Paginated<ReceiptDto>> {
    if (q.storeId) await this.readableStore(q.storeId);
    const where: Prisma.InventoryReceiptWhereInput = { storeId: q.storeId ?? storeFilter('inventory.view') };
    const [rows, total] = await Promise.all([
      this.db.inventoryReceipt.findMany({ where, include: receiptInclude, orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }], ...pageArgs(q) }),
      this.db.inventoryReceipt.count({ where }),
    ]);
    return paginated(rows.map((r) => this.receiptDto(r, false)), total, q);
  }

  async receipt(id: string): Promise<ReceiptDto> {
    const row = await this.db.inventoryReceipt.findUnique({ where: { id }, include: receiptInclude });
    if (!row) throw notFound('Receipt');
    assertCan('inventory.view', row.storeId);
    return this.receiptDto(row, true);
  }

  // ─── Helpers ──────────────────────────────────────────

  private async stockContext(tx: { organization: TenantPrisma['organization'] }, storeId: string): Promise<StockContext> {
    const { orgId, userId } = auth();
    const org = await tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: { allowNegativeStock: true } });
    return { orgId, storeId, actorId: userId, allowNegative: org.allowNegativeStock };
  }

  /** 404 for another business's store, then the store-scoped permission. Archived stores take no stock. */
  private async writableStore(storeId: string, permission: PermissionKey): Promise<string> {
    const store = await this.db.store.findUnique({ where: { id: storeId }, select: { id: true, status: true } });
    if (!store) throw notFound('Store');
    assertCan(permission, store.id);
    if (store.status !== 'ACTIVE') {
      throw new AppError('VALIDATION_ERROR', 'This store is archived', [{ path: 'storeId', message: 'This store is archived' }]);
    }
    return store.id;
  }

  private async readableStore(storeId: string) {
    if (!(await this.db.store.findUnique({ where: { id: storeId }, select: { id: true } }))) throw notFound('Store');
    assertCan('inventory.view', storeId);
  }

  /** Variants of this business whose product tracks stock, keyed by id. Errors point at the request line. */
  private async trackedVariants(ids: string[], field: 'lines' | 'items' | 'variantId') {
    const rows = await this.db.productVariant.findMany({
      where: { id: { in: ids } },
      select: { id: true, sku: true, name: true, cost: true, product: { select: { name: true, trackInventory: true } } },
    });
    const byId = new Map(rows.map((v) => [v.id, v]));
    const path = (i: number) => (field === 'variantId' ? 'variantId' : `${field}.${i}.variantId`);
    // Another business's variant is a 404, like any other id (BR-020).
    const missing = ids.findIndex((id) => !byId.has(id));
    if (missing >= 0) throw new AppError('NOT_FOUND', 'Item not found', [{ path: path(missing), message: 'Item not found' }]);
    const details = ids.flatMap((id, i) => {
      const v = byId.get(id)!;
      return v.product.trackInventory ? [] : [{ path: path(i), message: `${v.product.name} doesn’t track stock` }];
    });
    if (details.length) throw new AppError('VALIDATION_ERROR', details[0].message, details);
    return new Map(
      rows.map((v) => [v.id, { id: v.id, cost: v.cost, label: `${v.product.name}${v.name ? ` ${v.name}` : ''} (${v.sku})` }]),
    );
  }

  private async movementsById(ids: string[]): Promise<StockMovementDto[]> {
    const rows = await this.db.stockMovement.findMany({ where: { id: { in: ids } }, include: movementInclude });
    const byId = new Map(rows.map((m) => [m.id, m]));
    return ids.map((id) => this.movementDto(byId.get(id)!));
  }

  private movementDto(m: MovementRow): StockMovementDto {
    return {
      id: m.id,
      createdAt: m.createdAt.toISOString(),
      type: m.type,
      store: m.store,
      variant: ref(m.variant),
      quantity: m.quantity.toString(),
      balanceAfter: m.balanceAfter.toString(),
      unitCost: showCost() ? (m.unitCost?.toString() ?? null) : null,
      reason: m.reason,
      note: m.note,
      reference: m.sale
        ? { type: 'SALE', id: m.sale.id, number: m.sale.number }
        : m.receiptId
          ? { type: 'RECEIPT', id: m.receiptId }
          : null,
      actor: m.actor,
    };
  }

  private receiptDto(r: ReceiptRow, withItems: boolean): ReceiptDto {
    const cost = showCost();
    const total = r.items.reduce((sum, i) => sum.add(i.quantity.mul(i.unitCost)), new Prisma.Decimal(0));
    return {
      id: r.id,
      store: r.store,
      supplierName: r.supplierName,
      reference: r.reference,
      note: r.note,
      receivedAt: r.receivedAt.toISOString(),
      receivedBy: r.receivedBy,
      itemCount: r.items.length,
      total: cost ? total.toFixed(2) : null,
      ...(withItems && {
        items: r.items.map((i) => ({
          variant: ref(i.variant),
          quantity: i.quantity.toString(),
          unitCost: cost ? i.unitCost.toString() : null,
          lineTotal: cost ? i.quantity.mul(i.unitCost).toFixed(2) : null,
        })),
      }),
    };
  }
}
