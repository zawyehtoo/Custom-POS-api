import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AdjustmentReason, StockMovementType } from '@zawyehtoo/shared';
import { AppError } from '../../common/errors';
import type { Db } from '../../common/prisma';

export interface StockContext {
  orgId: string;
  storeId: string;
  actorId: string;
  allowNegative: boolean;
}

export interface StockLine {
  variantId: string;
  /** For error messages, e.g. "Cola 330ml (COLA)". */
  label: string;
  /** Signed whole units. */
  delta: number;
  type: StockMovementType;
  unitCost?: Prisma.Decimal | string | null;
  receiptId?: string;
  saleId?: string;
  reason?: AdjustmentReason;
  note?: string | null;
  /** Opening stock: only allowed before any other movement for this store and variant. */
  mustBeFirst?: boolean;
}

/**
 * The only way stock changes (PRD §5.6, Technical Plan §1.6). For each line, inside the caller's
 * transaction: make sure the Inventory row exists, change it with a conditional UPDATE (which
 * row-locks it until commit), then append a StockMovement with the resulting balance. So
 * Inventory.quantity always equals the sum of its movements, and concurrent writers queue on the
 * row instead of overselling. Lines go in variant-id order so two writers can't deadlock.
 *
 * Raw SQL bypasses the tenant extension, so organizationId is always an explicit parameter.
 * The INSUFFICIENT_STOCK / OPENING_STOCK_EXISTS checks stay here: they depend on the row lock taken mid-loop.
 */
@Injectable()
export class StockLedger {
  async move(tx: Db, ctx: StockContext, lines: StockLine[]): Promise<string[]> {
    const { orgId, storeId } = ctx;
    const ids: string[] = [];
    const ordered = [...lines].sort((a, b) => (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0));
    for (const line of ordered) {
      const where = Prisma.sql`"organizationId" = ${orgId}::uuid AND "storeId" = ${storeId}::uuid AND "variantId" = ${line.variantId}::uuid`;
      await tx.$executeRaw`
        INSERT INTO "Inventory" (id, "organizationId", "storeId", "variantId", quantity, "updatedAt")
        VALUES (gen_random_uuid(), ${orgId}::uuid, ${storeId}::uuid, ${line.variantId}::uuid, 0, now())
        ON CONFLICT ("storeId", "variantId") DO NOTHING`;
      const guard = line.delta < 0 && !ctx.allowNegative ? Prisma.sql`AND quantity + ${line.delta} >= 0` : Prisma.empty;
      const [row] = await tx.$queryRaw<{ quantity: Prisma.Decimal }[]>`
        UPDATE "Inventory" SET quantity = quantity + ${line.delta}, "updatedAt" = now()
        WHERE ${where} ${guard}
        RETURNING quantity`;
      if (!row) {
        const [current] = await tx.$queryRaw<{ quantity: Prisma.Decimal }[]>`SELECT quantity FROM "Inventory" WHERE ${where}`;
        const available = current.quantity.toString();
        throw new AppError('INSUFFICIENT_STOCK', `Only ${available} of ${line.label} in stock`, [
          { variantId: line.variantId, requested: String(-line.delta), available },
        ]);
      }
      // Checked after the UPDATE: the row lock makes a concurrent first movement visible here.
      if (line.mustBeFirst) {
        const earlier = await tx.stockMovement.count({ where: { organizationId: orgId, storeId, variantId: line.variantId } });
        if (earlier) {
          throw new AppError('OPENING_STOCK_EXISTS', `${line.label} already has stock history in this store. Use an adjustment instead.`, {
            variantId: line.variantId,
          });
        }
      }
      const movement = await tx.stockMovement.create({
        data: {
          organizationId: orgId,
          storeId,
          variantId: line.variantId,
          type: line.type,
          quantity: line.delta,
          balanceAfter: row.quantity,
          unitCost: line.unitCost ?? null,
          receiptId: line.receiptId,
          saleId: line.saleId,
          reason: line.reason,
          note: line.note ?? null,
          actorId: ctx.actorId,
        },
        select: { id: true },
      });
      ids.push(movement.id);
    }
    return ids;
  }
}
