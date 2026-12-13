import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PAYMENT_METHOD_LABELS, priceCart, PricingError, REFERENCE_REQUIRED_METHODS, toCents, type Paginated } from '@zawyehtoo/shared';
import { AuditService } from '../../common/audit.service';
import { assertCan, auth, can, holdsAnywhere, storeFilter, storeScope } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { isUniqueViolation, requestHash } from '../../common/idempotency';
import { pageArgs, paginated } from '../../common/pagination';
import { StockLedger } from '../inventory/stock-ledger';
import { SessionsRepository } from '../sessions/sessions.repository';
import {
  s,
  toSaleDto,
  type CheckoutDto,
  type ReferenceCheckDto,
  type ReferenceCheckQueryDto,
  type SaleDto,
  type SalesQueryDto,
  type TotalMismatchDetails,
} from './sales.dto';
import { SalesRepository } from './sales.repository';

@Injectable()
export class SalesService {
  constructor(
    private readonly sales: SalesRepository,
    private readonly sessions: SessionsRepository,
    private readonly ledger: StockLedger,
    private readonly audit: AuditService,
  ) {}

  /**
   * POST /sales (Technical Plan §1.6). One transaction: lock the session, price the cart, check
   * payments, number the sale, write it, take the stock. A retry with the same Idempotency-Key and
   * body returns the original sale (`created: false`).
   */
  async checkout(input: CheckoutDto, key: string): Promise<{ sale: SaleDto; created: boolean }> {
    const { orgId, userId } = auth();
    const hash = requestHash(input);
    const replay = async () => {
      const prior = await this.sales.findByIdempotencyKey(orgId, key);
      if (!prior) return null;
      if (prior.requestHash !== hash) throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different sale');
      return { sale: await this.get(prior.id), created: false };
    };
    const earlier = await replay();
    if (earlier) return earlier;

    try {
      const saleId = await this.sales.transaction(
        async (tx) => {
          // 2. Session: open, the caller's own, in a store where they can sell (BR-015).
          const session = await this.sessions.lock(tx, orgId, input.sessionId);
          if (session.status !== 'OPEN') throw new AppError('SESSION_NOT_OPEN', 'This register was closed');
          if (session.openedById !== userId) throw new AppError('SESSION_NOT_OWNED', 'You can only sell on your own register session');
          assertCan('sale.create', session.storeId);
          const discounted = !!input.cartDiscount || input.items.some((i) => i.discount);
          if (discounted && !can('discount.apply', session.storeId)) {
            throw new AppError('DISCOUNT_NOT_ALLOWED', 'You don’t have permission to give discounts');
          }

          // 3. Variants: this business's, not archived (BR-017).
          const variants = await this.sales.findVariants(tx, input.items.map((i) => i.variantId));
          const byId = new Map(variants.map((v) => [v.id, v]));
          const missing = input.items.findIndex((i) => !byId.has(i.variantId));
          if (missing >= 0) throw new AppError('NOT_FOUND', 'Item not found', [{ path: `items.${missing}.variantId`, message: 'Item not found' }]);
          const archived = variants.filter((v) => v.status !== 'ACTIVE' || v.product.status !== 'ACTIVE').map((v) => v.id);
          if (archived.length) throw new AppError('ARCHIVED_ITEM', 'Some items are no longer for sale', { variantIds: archived });

          const org = await this.sales.findOrganization(tx, orgId);
          const [store, register, cashier] = await this.sales.findSaleContext(tx, session.storeId, session.registerId, userId);

          // 4. Price with the shared module (PRD §8) and compare with what the cashier saw (BR-026).
          const lines = input.items.map((i) => ({ ...i, variant: byId.get(i.variantId)! }));
          const allCash = input.payments.every((p) => p.method === 'CASH');
          let priced: ReturnType<typeof priceCart>;
          try {
            priced = priceCart({
              lines: lines.map((l) => ({ unitPrice: s(l.variant.price), quantity: l.quantity, discount: l.discount })),
              cartDiscount: input.cartDiscount,
              precision: org.currencyPrecision,
              cashRounding: org.cashRoundingIncrement,
              allCash,
            });
          } catch (e) {
            if (!(e instanceof PricingError)) throw e;
            const path = e.path.map((p) => (p === 'lines' ? 'items' : p)).join('.');
            throw new AppError('VALIDATION_ERROR', e.message, [{ path, message: e.message }]);
          }
          if (toCents(input.expectedTotal) !== toCents(priced.total)) {
            const details: TotalMismatchDetails = {
              subtotal: priced.subtotal,
              discountTotal: priced.discountTotal,
              roundingAdjustment: priced.roundingAdjustment,
              total: priced.total,
              lines: lines.map((l, i) => ({ variantId: l.variantId, unitPrice: s(l.variant.price), lineTotal: priced.lines[i].lineTotal })),
            };
            throw new AppError('TOTAL_MISMATCH', 'Prices changed since this cart was built', details);
          }

          // 5. Payments (PRD §5.9, BR-014).
          const disabled = new Set(await this.sales.findDisabledPaymentMethods(tx));
          input.payments.forEach((p, i) => {
            if (disabled.has(p.method)) {
              throw new AppError('VALIDATION_ERROR', `${PAYMENT_METHOD_LABELS[p.method]} is turned off`, [
                { path: `payments.${i}.method`, message: 'This payment method is turned off' },
              ]);
            }
            if (REFERENCE_REQUIRED_METHODS.includes(p.method) && !p.reference) {
              throw new AppError('REFERENCE_REQUIRED', `Enter the ${PAYMENT_METHOD_LABELS[p.method]} reference`, { paymentIndex: i });
            }
            if (p.tendered !== undefined && p.method !== 'CASH') throw new AppError('PAYMENT_MISMATCH', 'Only cash payments can have change');
            if (p.tendered !== undefined && toCents(p.tendered) < toCents(p.amount)) {
              throw new AppError('PAYMENT_MISMATCH', 'Cash tendered is less than the amount');
            }
          });
          const paid = input.payments.reduce((sum, p) => sum + toCents(p.amount), 0n);
          if (paid !== toCents(priced.total)) throw new AppError('PAYMENT_MISMATCH', 'Payments don’t add up to the total');

          const customer = input.customerId ? await this.sales.findCustomer(tx, input.customerId) : null;
          if (input.customerId && !customer) throw notFound('Customer');

          // 6. Number: per-store sequence, inside the transaction, so numbers have no gaps.
          const seq = await this.sales.nextSaleSeq(tx, orgId, store.id);

          // 7. Sale, items and payments, with snapshots (BR-016).
          const sale = await this.sales.createSale(tx, {
            organizationId: orgId,
            storeId: store.id,
            sessionId: session.id,
            cashierId: userId,
            customerId: customer?.id ?? null,
            seq,
            number: `${store.code}-${String(seq).padStart(6, '0')}`,
            subtotal: priced.subtotal,
            cartDiscountType: input.cartDiscount?.type ?? null,
            cartDiscountValue: input.cartDiscount?.value ?? null,
            discountTotal: priced.discountTotal,
            roundingAdjustment: priced.roundingAdjustment,
            total: priced.total,
            currency: org.currency,
            storeName: store.name,
            storeCode: store.code,
            registerName: register.name,
            cashierName: cashier.name,
            customerName: customer?.name ?? null,
            customerPhone: customer?.phone ?? null,
            note: input.note ?? null,
            idempotencyKey: key,
            requestHash: hash,
          });
          await this.sales.createItems(
            tx,
            lines.map((l, i) => ({
              id: orderedId(i),
              organizationId: orgId,
              saleId: sale.id,
              variantId: l.variantId,
              productName: l.variant.product.name,
              variantName: l.variant.name,
              sku: l.variant.sku,
              barcode: l.variant.barcodes[0]?.code ?? null,
              categoryName: l.variant.product.category?.name ?? null,
              unitPrice: l.variant.price,
              unitCost: l.variant.cost,
              quantity: l.quantity,
              lineDiscountType: l.discount?.type ?? null,
              lineDiscountValue: l.discount?.value ?? null,
              lineDiscount: priced.lines[i].lineDiscount,
              cartDiscountAlloc: priced.lines[i].cartDiscountAlloc,
              lineTotal: priced.lines[i].lineTotal,
            })),
          );
          await this.sales.createPayments(
            tx,
            input.payments.map((p, i) => ({
              id: orderedId(i),
              organizationId: orgId,
              saleId: sale.id,
              method: p.method,
              amount: p.amount,
              tendered: p.method === 'CASH' ? (p.tendered ?? p.amount) : null,
              change: p.method === 'CASH' ? fromDiff(p.tendered ?? p.amount, p.amount) : null,
              reference: p.reference ?? null,
            })),
          );

          // 8. Stock, for products that track it (BR-007, BR-027).
          await this.ledger.move(
            tx,
            { orgId, storeId: store.id, actorId: userId, allowNegative: org.allowNegativeStock },
            lines
              .filter((l) => l.variant.product.trackInventory)
              .map((l) => ({
                variantId: l.variantId,
                label: `${l.variant.product.name}${l.variant.name ? ` ${l.variant.name}` : ''} (${l.variant.sku})`,
                delta: -Number(l.quantity),
                type: 'SALE',
                unitCost: l.variant.cost,
                saleId: sale.id,
              })),
          );

          // 9. Audit (BR-013).
          await this.audit.record(tx, {
            action: 'sale.completed',
            resourceType: 'Sale',
            resourceId: sale.id,
            storeId: store.id,
            after: { number: sale.number, total: priced.total, payments: input.payments.map((p) => ({ method: p.method, amount: p.amount })) },
          });
          return sale.id;
        },
        { timeout: 10_000 },
      );
      return { sale: await this.get(saleId), created: true };
    } catch (e) {
      // A concurrent request with the same key won the unique index: return its sale.
      if (isUniqueViolation(e, 'idempotencyKey')) return (await replay())!;
      throw e;
    }
  }

  async get(id: string): Promise<SaleDto> {
    const sale = await this.sales.findById(id);
    if (!sale) throw notFound('Sale');
    this.assertCanSee(sale);
    return toSaleDto(sale, holdsAnywhere('product.view_cost'));
  }

  /** Sales history (PRD §5.7), also the POS's recent sales (sessionId). Filters combine. */
  async list(q: SalesQueryDto): Promise<Paginated<SaleDto>> {
    if (q.storeId) {
      if (!(await this.sales.storeExists(q.storeId))) throw notFound('Store');
      assertCan('sale.view', q.storeId);
    }
    const and: Prisma.SaleWhereInput[] = [];
    const visible = visibleSales(auth().userId);
    if (visible) and.push(visible);
    if (q.q) {
      and.push({
        OR: [
          { number: { contains: q.q, mode: 'insensitive' } },
          { payments: { some: { reference: { contains: q.q, mode: 'insensitive' } } } },
        ],
      });
    }
    const where: Prisma.SaleWhereInput = {
      storeId: q.storeId ?? storeFilter('sale.view'),
      sessionId: q.sessionId,
      cashierId: q.cashierId,
      customerId: q.customerId,
      createdAt: { gte: q.from, lt: q.to },
      payments: q.method ? { some: { method: q.method } } : undefined,
      AND: and,
    };
    const [rows, total] = await this.sales.findPage(where, pageArgs(q));
    const cost = holdsAnywhere('product.view_cost');
    return paginated(rows.map((r) => toSaleDto(r, cost)), total, q);
  }

  /**
   * PRD §5.9: warn (never block) when a payment reference was used before anywhere in the
   * organization. Only sales the caller may view are listed; the rest just count toward `used`.
   */
  async referenceCheck(q: ReferenceCheckQueryDto): Promise<ReferenceCheckDto> {
    const rows = await this.sales.findPaymentsByReference(q.reference);
    return {
      used: rows.length > 0,
      sales: rows
        .filter((p) => this.canSee(p.sale))
        .map((p) => ({ id: p.sale.id, number: p.sale.number, createdAt: p.sale.createdAt.toISOString(), method: p.method })),
    };
  }

  private canSee(sale: { storeId: string; cashierId: string }) {
    return can('sale.view', sale.storeId) && (sale.cashierId === auth().userId || seesAllSales(sale.storeId));
  }

  private assertCanSee(sale: { storeId: string; cashierId: string }) {
    assertCan('sale.view', sale.storeId);
    if (!this.canSee(sale)) throw notFound('Sale');
  }
}

/**
 * Item and payment ids that sort in the order entered (the rows have no position column, and
 * createMany gives every row the same timestamp). The first 8 hex digits are the index; the rest is
 * a random UUID's, so ids stay unique.
 */
const orderedId = (i: number) => `${i.toString(16).padStart(8, '0')}${randomUUID().slice(8)}`;

const fromDiff = (a: string, b: string) => new Prisma.Decimal(a).sub(b).toString();

/**
 * Cashiers see only their own sales (Technical Plan §7.4). Managers (session history or reports in a
 * store) see everyone's sales in that store. Undefined: no restriction.
 */
function visibleSales(userId: string): Prisma.SaleWhereInput | undefined {
  const history = storeScope('register.view_history');
  const reports = storeScope('report.view');
  if (history === 'ALL' || reports === 'ALL') return undefined;
  return { OR: [{ cashierId: userId }, { storeId: { in: [...history, ...reports] } }] };
}

/** Managers (session history or reports in the store) see everyone's sales; cashiers only their own. */
// ponytail: inferred from existing permissions; M5 may add an explicit "see all sales" permission.
const seesAllSales = (storeId: string) => can('register.view_history', storeId) || can('report.view', storeId);
