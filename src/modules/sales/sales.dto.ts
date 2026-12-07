import type { Prisma } from '@prisma/client';
import {
  checkoutSchema,
  referenceCheckQuery,
  salesQuery,
  type ReferenceCheckDto,
  type SaleDto,
  type TotalMismatchDetails,
} from '@zawyehtoo/shared';
import type { z } from 'zod';

export { checkoutSchema, referenceCheckQuery, salesQuery };
export type CheckoutDto = z.output<typeof checkoutSchema>;
export type SalesQueryDto = z.output<typeof salesQuery>;
export type ReferenceCheckQueryDto = z.output<typeof referenceCheckQuery>;
export type { ReferenceCheckDto, SaleDto, TotalMismatchDetails };

export const saleInclude = {
  items: { orderBy: { id: 'asc' } },
  payments: { orderBy: { id: 'asc' } },
  session: { select: { register: { select: { store: true } } } },
} as const satisfies Prisma.SaleInclude;
export type SaleRow = Prisma.SaleGetPayload<{ include: typeof saleInclude }>;

/** What checkout needs of each variant: price, cost and the snapshot fields (BR-016). */
export const saleVariantInclude = {
  product: { select: { name: true, status: true, trackInventory: true, category: { select: { name: true } } } },
  barcodes: { select: { code: true }, orderBy: { createdAt: 'asc' }, take: 1 },
} as const satisfies Prisma.ProductVariantInclude;
export type SaleVariant = Prisma.ProductVariantGetPayload<{ include: typeof saleVariantInclude }>;

export const s = (d: Prisma.Decimal) => d.toString();

/** `cost`: whether the caller may see unit costs (product.view_cost). */
export function toSaleDto(r: SaleRow, cost: boolean): SaleDto {
  const store = r.session.register.store;
  return {
    id: r.id,
    number: r.number,
    createdAt: r.createdAt.toISOString(),
    currency: r.currency,
    store: {
      id: store.id,
      code: r.storeCode,
      name: r.storeName,
      address: store.address,
      phone: store.phone,
      timezone: store.timezone,
      receiptHeader: store.receiptHeader,
      receiptFooter: store.receiptFooter,
    },
    sessionId: r.sessionId,
    registerName: r.registerName,
    cashier: { id: r.cashierId, name: r.cashierName },
    customer: r.customerId ? { id: r.customerId, name: r.customerName!, phone: r.customerPhone } : null,
    items: r.items.map((i) => ({
      id: i.id,
      variantId: i.variantId,
      productName: i.productName,
      variantName: i.variantName,
      sku: i.sku,
      barcode: i.barcode,
      unitPrice: s(i.unitPrice),
      quantity: s(i.quantity),
      lineDiscount: s(i.lineDiscount),
      cartDiscountAlloc: s(i.cartDiscountAlloc),
      lineTotal: s(i.lineTotal),
      ...(cost && { unitCost: s(i.unitCost) }),
    })),
    subtotal: s(r.subtotal),
    discountTotal: s(r.discountTotal),
    cartDiscount: r.cartDiscountType ? { type: r.cartDiscountType, value: s(r.cartDiscountValue!) } : null,
    roundingAdjustment: s(r.roundingAdjustment),
    total: s(r.total),
    payments: r.payments.map((p) => ({
      method: p.method,
      amount: s(p.amount),
      tendered: p.tendered ? s(p.tendered) : null,
      change: p.change ? s(p.change) : null,
      reference: p.reference,
    })),
    note: r.note,
  };
}
