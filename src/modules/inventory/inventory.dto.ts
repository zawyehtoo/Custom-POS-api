import { Prisma } from '@prisma/client';
import {
  adjustStockSchema,
  inventoryListQuery,
  movementsQuery,
  openingStockSchema,
  receiptsQuery,
  receiveStockSchema,
  thresholdSchema,
  type InventoryItemDto,
  type ReceiptDto,
  type StockMovementDto,
} from '@zawyehtoo/shared';
import type { z } from 'zod';

export { adjustStockSchema, inventoryListQuery, movementsQuery, openingStockSchema, receiptsQuery, receiveStockSchema, thresholdSchema };
export type OpeningStockDto = z.output<typeof openingStockSchema>;
export type ReceiveStockDto = z.output<typeof receiveStockSchema>;
export type AdjustStockDto = z.output<typeof adjustStockSchema>;
export type ThresholdDto = z.output<typeof thresholdSchema>;
export type InventoryListQueryDto = z.output<typeof inventoryListQuery>;
export type MovementsQueryDto = z.output<typeof movementsQuery>;
export type ReceiptsQueryDto = z.output<typeof receiptsQuery>;
export type { InventoryItemDto, ReceiptDto, StockMovementDto };

const variantRef = { select: { id: true, sku: true, name: true, product: { select: { name: true } } } } as const;
export const movementInclude = {
  store: { select: { id: true, code: true, name: true } },
  variant: variantRef,
  actor: { select: { id: true, name: true } },
  sale: { select: { id: true, number: true } },
} as const;
export const receiptInclude = {
  store: { select: { id: true, code: true, name: true } },
  receivedBy: { select: { id: true, name: true } },
  items: { include: { variant: variantRef }, orderBy: [{ variant: { product: { name: 'asc' } } }, { id: 'asc' }] },
} satisfies Prisma.InventoryReceiptInclude;
export const stockVariantSelect = {
  id: true,
  sku: true,
  name: true,
  cost: true,
  product: { select: { name: true, trackInventory: true } },
} as const satisfies Prisma.ProductVariantSelect;

export type MovementRow = Prisma.StockMovementGetPayload<{ include: typeof movementInclude }>;
export type ReceiptRow = Prisma.InventoryReceiptGetPayload<{ include: typeof receiptInclude }>;
type VariantRefRow = Prisma.ProductVariantGetPayload<typeof variantRef>;

/** A row of the inventory list query: every tracked variant, with its stock in one store. */
export interface InventoryRow {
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
}

const ref = (v: VariantRefRow) => ({ id: v.id, sku: v.sku, productName: v.product.name, variantName: v.name });

/** `cost`: whether the caller may see costs (product.view_cost). */
export const toInventoryItemDto = (r: InventoryRow, cost: boolean): InventoryItemDto => ({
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
});

export const toMovementDto = (m: MovementRow, cost: boolean): StockMovementDto => ({
  id: m.id,
  createdAt: m.createdAt.toISOString(),
  type: m.type,
  store: m.store,
  variant: ref(m.variant),
  quantity: m.quantity.toString(),
  balanceAfter: m.balanceAfter.toString(),
  unitCost: cost ? (m.unitCost?.toString() ?? null) : null,
  reason: m.reason,
  note: m.note,
  reference: m.sale
    ? { type: 'SALE', id: m.sale.id, number: m.sale.number }
    : m.receiptId
      ? { type: 'RECEIPT', id: m.receiptId }
      : null,
  actor: m.actor,
});

export function toReceiptDto(r: ReceiptRow, withItems: boolean, cost: boolean): ReceiptDto {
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
