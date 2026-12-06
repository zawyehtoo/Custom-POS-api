import { z } from 'zod';
import { id, money, optionalText, pagination } from './common';
import { ADJUSTMENT_REASONS, STOCK_MOVEMENT_TYPES, type AdjustmentReason, type StockMovementType } from '../enums';

// Inventory contracts: Technical Plan Part 2 §7.3 (Inventory) and §7.4. PRD §5.6.

/** Whole units in the MVP (PRD §5.6); the database keeps 3 decimals for later. */
export const stockQty = z.string().trim().regex(/^\d{1,9}$/, 'Enter a whole number, e.g. 12');
const positiveQty = stockQty.refine((v) => Number(v) > 0, 'Must be more than 0');
/** Signed change for adjustments, e.g. "-3" or "5". */
export const stockChange = z
  .string()
  .trim()
  .regex(/^[-+]?\d{1,9}$/, 'Enter a whole number, e.g. -3 or 5')
  .refine((v) => Number(v) !== 0, 'Can’t be 0')
  .transform((v) => String(Number(v)));

export const MAX_STOCK_LINES = 500;

/** Each variant once per request; repeats are flagged on the later line. */
const uniqueVariants =
  <K extends 'lines' | 'items'>(key: K) =>
  (value: Record<K, { variantId: string }[]>, ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    value[key].forEach((line, i) => {
      if (seen.has(line.variantId)) ctx.addIssue({ code: 'custom', path: [key, i, 'variantId'], message: 'This item is already listed' });
      seen.add(line.variantId);
    });
  };

export const openingStockSchema = z
  .object({
    storeId: id,
    lines: z.array(z.object({ variantId: id, quantity: positiveQty })).min(1, 'Add at least one item').max(MAX_STOCK_LINES),
  })
  .superRefine(uniqueVariants('lines'));

export const receiveStockSchema = z
  .object({
    storeId: id,
    supplierName: optionalText(120).optional(),
    reference: optionalText(60).optional(),
    note: optionalText(500).optional(),
    items: z
      .array(z.object({ variantId: id, quantity: positiveQty, unitCost: money }))
      .min(1, 'Add at least one item')
      .max(MAX_STOCK_LINES),
  })
  .superRefine(uniqueVariants('items'));

export const adjustStockSchema = z
  .object({
    storeId: id,
    reason: z.enum(ADJUSTMENT_REASONS),
    note: optionalText(500).optional(),
    lines: z.array(z.object({ variantId: id, quantityChange: stockChange })).min(1, 'Add at least one item').max(MAX_STOCK_LINES),
  })
  .superRefine(uniqueVariants('lines'))
  .superRefine((v, ctx) => {
    if (v.reason === 'OTHER' && !v.note) ctx.addIssue({ code: 'custom', path: ['note'], message: 'Explain the adjustment' });
  });

export const thresholdSchema = z.object({
  storeId: id,
  variantId: id,
  lowStockThreshold: stockQty.nullable(),
});

const flag = z.preprocess((v) => v === 'true' || v === true, z.boolean()).optional();

export const inventoryListQuery = pagination.extend({
  storeId: id,
  search: z.string().trim().max(100).optional(),
  lowStock: flag,
});

export const movementsQuery = pagination.extend({
  storeId: id.optional(),
  variantId: id.optional(),
  type: z.enum(STOCK_MOVEMENT_TYPES).optional(),
  /** From this instant (inclusive) up to `to` (exclusive). */
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

export const receiptsQuery = pagination.extend({ storeId: id.optional() });

// ─── DTOs ───────────────────────────────────────────────

export interface StockVariantRef {
  id: string;
  sku: string;
  productName: string;
  variantName: string | null;
}

export type StockStatus = 'OK' | 'LOW' | 'OUT';

/** One row of GET /inventory: a tracked variant in one store (0 when it never had stock). */
export interface InventoryItemDto {
  variantId: string;
  productId: string;
  sku: string;
  productName: string;
  variantName: string | null;
  unit: string;
  quantity: string;
  lowStockThreshold: string | null;
  /** OUT at 0 or below, LOW at or below the threshold. */
  status: StockStatus;
  /** Current cost, and quantity × cost. Null without product.view_cost. */
  cost: string | null;
  value: string | null;
}

export interface StockMovementDto {
  id: string;
  createdAt: string;
  type: StockMovementType;
  store: { id: string; code: string; name: string };
  variant: StockVariantRef;
  /** Signed: + in, - out. */
  quantity: string;
  balanceAfter: string;
  /** Null without product.view_cost. */
  unitCost: string | null;
  reason: AdjustmentReason | null;
  note: string | null;
  reference: { type: 'SALE' | 'RECEIPT'; id: string; number?: string | null } | null;
  actor: { id: string; name: string };
}

export interface ReceiptItemDto {
  variant: StockVariantRef;
  quantity: string;
  /** Null without product.view_cost, like lineTotal and the receipt total. */
  unitCost: string | null;
  lineTotal: string | null;
}

export interface ReceiptDto {
  id: string;
  store: { id: string; code: string; name: string };
  supplierName: string | null;
  reference: string | null;
  note: string | null;
  receivedAt: string;
  receivedBy: { id: string; name: string };
  itemCount: number;
  total: string | null;
  /** Only on GET /inventory/receipts/:id and POST /inventory/receipts. */
  items?: ReceiptItemDto[];
}
