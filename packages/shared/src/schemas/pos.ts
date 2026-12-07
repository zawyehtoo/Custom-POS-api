import { z } from 'zod';
import { blankAsNull, blankAsUndefined, email, id, money, optionalText, pagination, phone, text } from './common';
import { PAYMENT_METHODS, type PaymentMethod } from '../enums';

// Registers, sessions, checkout and sales: Technical Plan Part 2 §7.3 and §7.4. PRD §5.4, §5.5, §5.9.

const positiveMoney = money.refine((v) => Number(v) > 0, 'Must be more than 0');
const ISO = z.iso.datetime({ offset: true });

// ─── Sessions and cash ──────────────────────────────────

export const openSessionSchema = z.object({ openingCash: money });

export const CASH_MOVEMENT_TYPES = ['PAID_IN', 'PAID_OUT'] as const;
export type CashMovementType = (typeof CASH_MOVEMENT_TYPES)[number];
export const cashMovementSchema = z.object({
  type: z.enum(CASH_MOVEMENT_TYPES),
  amount: positiveMoney,
  reason: text(200).refine((v) => v.length >= 3, 'At least 3 characters'),
});

export const closeSessionSchema = z.object({ countedCash: money, note: optionalText(500).optional() });
export const forceCloseSessionSchema = z.object({ countedCash: money, note: text(500) });

export const sessionsQuery = pagination.extend({
  storeId: id.optional(),
  registerId: id.optional(),
  userId: id.optional(),
  status: z.enum(['OPEN', 'CLOSED']).optional(),
  /** Opened from this instant (inclusive) up to `to` (exclusive). */
  from: ISO.optional(),
  to: ISO.optional(),
});

export interface CashMovementDto {
  id: string;
  type: CashMovementType;
  amount: string;
  reason: string;
  createdAt: string;
  createdBy: { id: string; name: string };
}

export interface SessionDto {
  id: string;
  status: 'OPEN' | 'CLOSED';
  store: { id: string; code: string; name: string };
  register: { id: string; name: string };
  openedBy: { id: string; name: string };
  openedAt: string;
  openingCash: string;
}

export interface SessionSummary {
  openingCash: string;
  /** Cash applied to sales: tendered − change. */
  cashSales: string;
  paidIn: string;
  paidOut: string;
  expectedCash: string;
  countedCash: string;
  /** counted − expected: positive is over, negative is short. */
  difference: string;
  salesCount: number;
  totalsByMethod: { method: PaymentMethod; amount: string }[];
}

/** A row of GET /sessions. */
export interface SessionRowDto extends SessionDto {
  closedAt: string | null;
  closedBy: { id: string; name: string } | null;
  forceClosed: boolean;
  expectedCash: string | null;
  countedCash: string | null;
  difference: string | null;
}

export interface ClosedSessionDto extends SessionDto {
  closedAt: string;
  closedBy: { id: string; name: string };
  forceClosed: boolean;
  note: string | null;
  summary: SessionSummary;
  cashMovements: CashMovementDto[];
}

// ─── Checkout ───────────────────────────────────────────

export const discountSchema = z.object({ type: z.enum(['PERCENT', 'FIXED']), value: money });
export const MAX_SALE_LINES = 200;

export const checkoutSchema = z
  .object({
    sessionId: id,
    customerId: id.optional(),
    items: z
      .array(
        z.object({
          variantId: id,
          quantity: z.string().trim().regex(/^[1-9]\d{0,8}$/, 'Enter a whole number above 0'),
          discount: discountSchema.optional(),
        }),
      )
      .min(1, 'The cart is empty')
      .max(MAX_SALE_LINES),
    cartDiscount: discountSchema.optional(),
    payments: z
      .array(
        z.object({
          method: z.enum(PAYMENT_METHODS),
          amount: positiveMoney,
          tendered: positiveMoney.optional(),
          reference: optionalText(60).optional(),
        }),
      )
      .min(1, 'Add a payment')
      .max(10),
    expectedTotal: money,
    note: optionalText(500).optional(),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.items.forEach((item, i) => {
      if (seen.has(item.variantId)) ctx.addIssue({ code: 'custom', path: ['items', i, 'variantId'], message: 'This item is already in the cart' });
      seen.add(item.variantId);
    });
    v.payments.forEach((p, i) => {
      if (p.method === 'CASH' && v.payments.findIndex((q) => q.method === 'CASH') < i) {
        ctx.addIssue({ code: 'custom', path: ['payments', i, 'method'], message: 'Only one cash payment per sale' });
      }
    });
  });
export type CheckoutInput = z.input<typeof checkoutSchema>;

export interface SaleItemDto {
  id: string;
  variantId: string;
  productName: string;
  variantName: string | null;
  sku: string;
  barcode: string | null;
  unitPrice: string;
  quantity: string;
  lineDiscount: string;
  cartDiscountAlloc: string;
  lineTotal: string;
  /** Only with product.view_cost. */
  unitCost?: string;
}

export interface PaymentDto {
  method: PaymentMethod;
  amount: string;
  tendered: string | null;
  change: string | null;
  reference: string | null;
}

export interface SaleDto {
  id: string;
  number: string;
  createdAt: string;
  currency: string;
  /** Current store details, for printing the receipt. */
  store: {
    id: string;
    code: string;
    name: string;
    address: string | null;
    phone: string | null;
    timezone: string;
    receiptHeader: string | null;
    receiptFooter: string | null;
  };
  sessionId: string;
  registerName: string;
  cashier: { id: string; name: string };
  customer: { id: string; name: string; phone: string | null } | null;
  items: SaleItemDto[];
  subtotal: string;
  discountTotal: string;
  cartDiscount: { type: 'PERCENT' | 'FIXED'; value: string } | null;
  roundingAdjustment: string;
  total: string;
  payments: PaymentDto[];
  note: string | null;
}

/** Details of 409 TOTAL_MISMATCH: the server's totals. */
export interface TotalMismatchDetails {
  subtotal: string;
  discountTotal: string;
  roundingAdjustment: string;
  total: string;
  lines: { variantId: string; unitPrice: string; lineTotal: string }[];
}

export const salesQuery = pagination.extend({
  sessionId: id.optional(),
  storeId: id.optional(),
  cashierId: id.optional(),
  customerId: id.optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  /** Part of a sale number, or a payment reference. */
  q: blankAsUndefined(z.string().trim().max(60)),
  /** From this instant (inclusive) up to `to` (exclusive). */
  from: ISO.optional(),
  to: ISO.optional(),
});

export const referenceCheckQuery = z.object({ reference: z.string().trim().min(1).max(60) });
export interface ReferenceCheckDto {
  used: boolean;
  sales: { id: string; number: string; createdAt: string; method: PaymentMethod }[];
}

// ─── Customers (organization-wide, shared by stores: PRD §5.8) ─

export const createCustomerSchema = z.object({
  name: text(120),
  phone: blankAsUndefined(phone),
  email: blankAsUndefined(email),
  address: optionalText(300),
  note: optionalText(500),
});
/** Omitted fields stay as they are; an empty phone, email, address or note clears it. */
export const updateCustomerSchema = z.object({
  name: text(120).optional(),
  phone: blankAsNull(phone),
  email: blankAsNull(email),
  address: optionalText(300),
  note: optionalText(500),
});
export const customersQuery = pagination.extend({ search: z.string().trim().max(100).optional() });

export interface CustomerDto {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  note: string | null;
  createdAt: string;
}

/** GET /customers/:id. Spend counts every store's sales, whoever rang them up. */
export interface CustomerDetailDto extends CustomerDto {
  lifetimeSpend: string;
  salesCount: number;
  lastPurchaseAt: string | null;
}
