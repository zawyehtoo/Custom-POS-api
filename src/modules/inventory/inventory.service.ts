import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Paginated, PermissionKey } from '@zawyehtoo/shared';
import { AuditService } from '../../common/audit.service';
import { assertCan, auth, holdsAnywhere, storeFilter } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { isUniqueViolation, requestHash } from '../../common/idempotency';
import { pageArgs, paginated } from '../../common/pagination';
import type { Db } from '../../common/prisma';
import {
  toInventoryItemDto,
  toMovementDto,
  toReceiptDto,
  type AdjustStockDto,
  type InventoryItemDto,
  type InventoryListQueryDto,
  type MovementsQueryDto,
  type OpeningStockDto,
  type ReceiptDto,
  type ReceiptsQueryDto,
  type ReceiveStockDto,
  type StockMovementDto,
  type ThresholdDto,
} from './inventory.dto';
import { InventoryRepository } from './inventory.repository';
import { StockLedger, type StockContext } from './stock-ledger';

const showCost = () => holdsAnywhere('product.view_cost');

/** Audit entries keep the item's name as it was, so they stay readable after a rename. */
const withItemNames = <T extends { variantId: string }>(lines: T[], variants: Map<string, { label: string }>) =>
  lines.map((l) => ({ ...l, item: variants.get(l.variantId)!.label }));

@Injectable()
export class InventoryService {
  constructor(
    private readonly inventory: InventoryRepository,
    private readonly ledger: StockLedger,
    private readonly audit: AuditService,
  ) {}

  // ─── Writes ───────────────────────────────────────────

  async opening(input: OpeningStockDto): Promise<{ movements: StockMovementDto[] }> {
    const storeId = await this.writableStore(input.storeId, 'inventory.adjust');
    const variants = await this.trackedVariants(input.lines.map((l) => l.variantId), 'lines');
    const ids = await this.inventory.transaction(async (tx) => {
      const ids = await this.ledger.move(
        tx,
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
        after: { lines: withItemNames(input.lines, variants) },
      });
      return ids;
    });
    return { movements: await this.movementsById(ids) };
  }

  async receive(input: ReceiveStockDto, key?: string): Promise<ReceiptDto> {
    const storeId = await this.writableStore(input.storeId, 'inventory.receive');
    const variants = await this.trackedVariants(input.items.map((l) => l.variantId), 'items');
    const { orgId, userId } = auth();
    const [receiptId] = await this.once(key, 'receive', input, async (tx) => {
      const receipt = await this.inventory.createReceipt(
        tx,
        {
          organizationId: orgId,
          storeId,
          supplierName: input.supplierName ?? null,
          reference: input.reference ?? null,
          note: input.note ?? null,
          receivedById: userId,
        },
        input.items.map((i) => ({ organizationId: orgId, variantId: i.variantId, quantity: i.quantity, unitCost: i.unitCost })),
      );
      await this.ledger.move(
        tx,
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
      // Same lock order as the stock ledger (by variantId) so concurrent receipts can't deadlock.
      const byVariant = [...input.items].sort((a, b) => (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0));
      for (const i of byVariant) {
        if (!variants.get(i.variantId)!.cost.equals(i.unitCost)) {
          await this.inventory.updateVariantCost(tx, i.variantId, i.unitCost);
        }
      }
      await this.audit.record(tx, {
        action: 'inventory.received',
        resourceType: 'InventoryReceipt',
        resourceId: receipt.id,
        storeId,
        after: { supplierName: input.supplierName, reference: input.reference, items: withItemNames(input.items, variants) },
      });
      return [receipt.id];
    });
    return this.receipt(receiptId);
  }

  async adjust(input: AdjustStockDto, key?: string): Promise<{ movements: StockMovementDto[] }> {
    const storeId = await this.writableStore(input.storeId, 'inventory.adjust');
    const variants = await this.trackedVariants(input.lines.map((l) => l.variantId), 'lines');
    const ids = await this.once(key, 'adjust', input, async (tx) => {
      const ids = await this.ledger.move(
        tx,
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
        after: { reason: input.reason, note: input.note, lines: withItemNames(input.lines, variants) },
      });
      return ids;
    });
    return { movements: await this.movementsById(ids) };
  }

  /**
   * Runs the write once per optional Idempotency-Key (BR-019, as checkout): a retry gets the first
   * result's ids back, a different request with the same key is refused.
   */
  private async once(key: string | undefined, kind: string, input: unknown, write: (tx: Db) => Promise<string[]>): Promise<string[]> {
    if (!key) return this.inventory.transaction(write);
    const hash = requestHash({ kind, input });
    const replay = async () => {
      const prior = await this.inventory.findRequest(key);
      if (prior && prior.requestHash !== hash) {
        throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different request');
      }
      return prior?.resultIds;
    };
    const earlier = await replay();
    if (earlier) return earlier;
    try {
      return await this.inventory.transaction(async (tx) => {
        const ids = await write(tx);
        await this.inventory.createRequest(tx, { organizationId: auth().orgId, idempotencyKey: key, requestHash: hash, resultIds: ids });
        return ids;
      });
    } catch (e) {
      if (isUniqueViolation(e, 'idempotencyKey')) return (await replay())!;
      throw e;
    }
  }

  async setThreshold(input: ThresholdDto): Promise<{ lowStockThreshold: string | null }> {
    const storeId = await this.writableStore(input.storeId, 'inventory.adjust');
    const name = (await this.trackedVariants([input.variantId], 'variantId')).get(input.variantId)!.label;
    const { orgId } = auth();
    return this.inventory.transaction(async (tx) => {
      const before = await this.inventory.findInventory(tx, storeId, input.variantId);
      const row = await this.inventory.upsertThreshold(tx, orgId, storeId, input.variantId, input.lowStockThreshold);
      await this.audit.record(tx, {
        action: 'inventory.threshold_set',
        resourceType: 'ProductVariant',
        resourceId: input.variantId,
        storeId,
        before: { name, lowStockThreshold: before?.lowStockThreshold?.toString() ?? null },
        after: { name, lowStockThreshold: input.lowStockThreshold },
      });
      return { lowStockThreshold: row.lowStockThreshold?.toString() ?? null };
    });
  }

  // ─── Reads ────────────────────────────────────────────

  /** Every tracked variant in the store, including ones that never had stock (quantity 0). */
  async list(q: InventoryListQueryDto): Promise<Paginated<InventoryItemDto>> {
    await this.readableStore(q.storeId);
    const rows = await this.inventory.listInventory(auth().orgId, q);
    const cost = showCost();
    return paginated(
      rows.map((r) => toInventoryItemDto(r, cost)),
      Number(rows[0]?.total ?? 0),
      q,
    );
  }

  async movements(q: MovementsQueryDto): Promise<Paginated<StockMovementDto>> {
    if (q.storeId) await this.readableStore(q.storeId);
    const where: Prisma.StockMovementWhereInput = {
      storeId: q.storeId ?? storeFilter('inventory.view'),
      variantId: q.variantId,
      type: q.type,
      createdAt: { gte: q.from, lt: q.to },
    };
    const [rows, total] = await this.inventory.findMovementsPage(where, pageArgs(q));
    const cost = showCost();
    return paginated(rows.map((m) => toMovementDto(m, cost)), total, q);
  }

  async receipts(q: ReceiptsQueryDto): Promise<Paginated<ReceiptDto>> {
    if (q.storeId) await this.readableStore(q.storeId);
    const where: Prisma.InventoryReceiptWhereInput = { storeId: q.storeId ?? storeFilter('inventory.view') };
    const [rows, total] = await this.inventory.findReceiptsPage(where, pageArgs(q));
    const cost = showCost();
    return paginated(rows.map((r) => toReceiptDto(r, false, cost)), total, q);
  }

  async receipt(id: string): Promise<ReceiptDto> {
    const row = await this.inventory.findReceipt(id);
    if (!row) throw notFound('Receipt');
    assertCan('inventory.view', row.storeId);
    return toReceiptDto(row, true, showCost());
  }

  // ─── Helpers ──────────────────────────────────────────

  private async stockContext(tx: Db, storeId: string): Promise<StockContext> {
    const { orgId, userId } = auth();
    const allowNegative = await this.inventory.allowsNegativeStock(tx, orgId);
    return { orgId, storeId, actorId: userId, allowNegative };
  }

  /** 404 for another business's store, then the store-scoped permission. Archived stores take no stock. */
  private async writableStore(storeId: string, permission: PermissionKey): Promise<string> {
    const store = await this.inventory.findStore(storeId);
    if (!store) throw notFound('Store');
    assertCan(permission, store.id);
    if (store.status !== 'ACTIVE') {
      throw new AppError('VALIDATION_ERROR', 'This store is archived', [{ path: 'storeId', message: 'This store is archived' }]);
    }
    return store.id;
  }

  private async readableStore(storeId: string) {
    if (!(await this.inventory.findStore(storeId))) throw notFound('Store');
    assertCan('inventory.view', storeId);
  }

  /** Variants of this business whose product tracks stock, keyed by id. Errors point at the request line. */
  private async trackedVariants(ids: string[], field: 'lines' | 'items' | 'variantId') {
    const rows = await this.inventory.findVariants(ids);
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
    const rows = await this.inventory.findMovements(ids);
    const byId = new Map(rows.map((m) => [m.id, m]));
    const cost = showCost();
    return ids.map((id) => toMovementDto(byId.get(id)!, cost));
  }
}
