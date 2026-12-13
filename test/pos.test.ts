import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { ClosedSessionDto, ProductDto, SaleDto, SessionDto } from '@zawyehtoo/shared';
import { PrismaService } from '../src/common/prisma';
import { bearer, createUser, http, loginStaff, registerOrg, startApp, type Org } from './helpers';

let app: INestApplication;
let prisma: PrismaService;
beforeAll(async () => {
  app = await startApp();
  prisma = app.get(PrismaService);
});
afterAll(() => app.close());

const api = (p: string) => `/api/v1${p}`;
const post = (token: string, p: string, body: object, key?: string) => {
  const req = http().post(api(p)).set(bearer(token));
  return (key ? req.set('Idempotency-Key', key) : req).send(body);
};
const get = (token: string, p: string) => http().get(api(p)).set(bearer(token));

async function register(org: Org, name = 'Till 1', storeId = org.storeId): Promise<string> {
  return (await post(org.token, '/registers', { storeId, name }).expect(201)).body.id;
}
const open = (token: string, registerId: string, openingCash = '50000') => post(token, `/registers/${registerId}/sessions/open`, { openingCash });
async function item(org: Org, price: string, stock?: string, extra: object = {}): Promise<string> {
  const p = (await post(org.token, '/products', { name: `Item ${randomUUID().slice(0, 6)}`, variants: [{ price, cost: '100' }], ...extra }).expect(201)).body as ProductDto;
  const variantId = p.variants[0].id;
  if (stock) await post(org.token, '/inventory/opening', { storeId: org.storeId, lines: [{ variantId, quantity: stock }] }).expect(201);
  return variantId;
}
type Line = { variantId: string; quantity: string; discount?: object };
const sell = (token: string, sessionId: string, items: Line[], payments: object[], expectedTotal: string, extra: object = {}, key = randomUUID()) =>
  post(token, '/sales', { sessionId, items, payments, expectedTotal, ...extra }, key);
const cash = (amount: string, tendered?: string) => ({ method: 'CASH', amount, ...(tendered && { tendered }) });
async function stockOf(org: Org, variantId: string) {
  const res = await get(org.token, `/inventory?storeId=${org.storeId}&pageSize=200`).expect(200);
  return res.body.data.find((i: { variantId: string }) => i.variantId === variantId).quantity as string;
}
/** A store-scoped seller without discount.apply. */
async function seller(org: Org) {
  const role = await post(org.token, '/roles', {
    name: `Seller ${randomUUID().slice(0, 4)}`,
    storeScoped: true,
    permissions: ['pos.access', 'sale.create', 'sale.view', 'register.open', 'register.close', 'cash.movement', 'product.view', 'store.view'],
  }).expect(201);
  const user = await createUser(org.token, { roles: [{ roleId: role.body.id, storeId: org.storeId }] });
  return { token: await loginStaff(user.loginId), userId: user.id };
}

describe('register sessions', () => {
  it('opens once per register and per user, and reopening your own register returns it', async () => {
    const org = await registerOrg();
    const [till1, till2] = [await register(org), await register(org, 'Till 2')];
    const first = await open(org.token, till1).expect(201);
    expect(first.body as SessionDto).toMatchObject({ status: 'OPEN', register: { id: till1, name: 'Till 1' }, openingCash: '50000' });
    expect((await open(org.token, till1).expect(200)).body.id).toBe(first.body.id);
    const elsewhere = await open(org.token, till2).expect(409);
    expect(elsewhere.body.error).toMatchObject({ code: 'USER_HAS_OPEN_SESSION', details: { sessionId: first.body.id, registerName: 'Till 1' } });

    const other = await seller(org);
    expect((await open(other.token, till1).expect(409)).body.error.code).toBe('REGISTER_IN_USE');
    expect((await get(other.token, '/registers?storeId=' + org.storeId).expect(200)).body.data.find((r: { id: string }) => r.id === till1).openSession).toMatchObject({
      id: first.body.id,
    });
    expect((await get(org.token, '/sessions/current').expect(200)).body.session.id).toBe(first.body.id);
    expect((await get(other.token, '/sessions/current').expect(200)).body.session).toBeNull();
  });

  it('records cash in and out once per idempotency key', async () => {
    const org = await registerOrg();
    const session = (await open(org.token, await register(org)).expect(201)).body as SessionDto;
    const key = randomUUID();
    const body = { type: 'PAID_OUT', amount: '3000', reason: 'Ice for the cooler' };
    const first = await post(org.token, `/sessions/${session.id}/cash-movements`, body, key).expect(201);
    expect((await post(org.token, `/sessions/${session.id}/cash-movements`, body, key).expect(200)).body.id).toBe(first.body.id);
    expect((await post(org.token, `/sessions/${session.id}/cash-movements`, { ...body, amount: '4000' }, key).expect(409)).body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    await post(org.token, `/sessions/${session.id}/cash-movements`, body).expect(400);
    const other = await seller(org);
    expect((await post(other.token, `/sessions/${session.id}/cash-movements`, body, randomUUID()).expect(409)).body.error.code).toBe('SESSION_NOT_OWNED');
  });

  it('closes blind with the PRD §5.5 formula, and a second close returns it unchanged', async () => {
    const org = await registerOrg();
    const v = await item(org, '10000', '100');
    const session = (await open(org.token, await register(org), '50000').expect(201)).body as SessionDto;
    // Cash 25,000 tendered 30,000 (change 5,000) + KBZPay 5,000 on a 30,000 sale; then a 20,000 cash sale.
    await sell(org.token, session.id, [{ variantId: v, quantity: '3' }], [cash('25000', '30000'), { method: 'KBZPAY', amount: '5000', reference: 'KBZ-1' }], '30000').expect(201);
    await sell(org.token, session.id, [{ variantId: v, quantity: '2' }], [cash('20000')], '20000').expect(201);
    await post(org.token, `/sessions/${session.id}/cash-movements`, { type: 'PAID_IN', amount: '10000', reason: 'Change float' }, randomUUID()).expect(201);
    await post(org.token, `/sessions/${session.id}/cash-movements`, { type: 'PAID_OUT', amount: '2000', reason: 'Delivery tip' }, randomUUID()).expect(201);

    const closed = (await post(org.token, `/sessions/${session.id}/close`, { countedCash: '102500' }).expect(200)).body as ClosedSessionDto;
    // expected = 50,000 + 45,000 + 10,000 − 2,000 = 103,000
    expect(closed.summary).toEqual({
      openingCash: '50000',
      cashSales: '45000',
      paidIn: '10000',
      paidOut: '2000',
      expectedCash: '103000',
      countedCash: '102500',
      difference: '-500',
      salesCount: 2,
      totalsByMethod: [
        { method: 'CASH', amount: '45000' },
        { method: 'KBZPAY', amount: '5000' },
      ],
    });
    expect(closed).toMatchObject({ status: 'CLOSED', forceClosed: false });
    expect(closed.cashMovements.map((m) => m.type)).toEqual(['PAID_IN', 'PAID_OUT']);
    const again = (await post(org.token, `/sessions/${session.id}/close`, { countedCash: '1' }).expect(200)).body as ClosedSessionDto;
    expect(again.summary.countedCash).toBe('102500');
    expect((await sell(org.token, session.id, [{ variantId: v, quantity: '1' }], [cash('10000')], '10000').expect(409)).body.error.code).toBe('SESSION_NOT_OPEN');
  });

  it('lets only the owner close, and a manager force close with a note', async () => {
    const org = await registerOrg();
    const cashier = await seller(org);
    const session = (await open(cashier.token, await register(org)).expect(201)).body as SessionDto;
    expect((await post(org.token, `/sessions/${session.id}/close`, { countedCash: '0' }).expect(409)).body.error.code).toBe('SESSION_NOT_OWNED');
    await post(org.token, `/sessions/${session.id}/force-close`, { countedCash: '50000' }).expect(400);
    await post(cashier.token, `/sessions/${session.id}/force-close`, { countedCash: '50000', note: 'x' }).expect(403);
    const closed = (await post(org.token, `/sessions/${session.id}/force-close`, { countedCash: '50000', note: 'Left open overnight' }).expect(200)).body;
    expect(closed).toMatchObject({ status: 'CLOSED', forceClosed: true, note: 'Left open overnight', summary: { difference: '0' } });
    const list = (await get(org.token, `/sessions?storeId=${org.storeId}`).expect(200)).body;
    expect(list.data[0]).toMatchObject({ id: session.id, forceClosed: true, expectedCash: '50000' });
    expect((await get(org.token, `/sessions/${session.id}`).expect(200)).body.summary.salesCount).toBe(0);
  });
});

describe('checkout', () => {
  async function ready(stock = '50') {
    const org = await registerOrg();
    const v = await item(org, '4500', stock);
    const session = (await open(org.token, await register(org)).expect(201)).body as SessionDto;
    return { org, v, session };
  }

  it('sells with split cash + KBZPay: numbers the sale, takes stock, records change', async () => {
    const { org, v, session } = await ready();
    const res = await sell(org.token, session.id, [{ variantId: v, quantity: '2' }], [cash('5000', '10000'), { method: 'KBZPAY', amount: '4000', reference: 'TX123' }], '9000').expect(201);
    const sale = res.body as SaleDto;
    expect(sale.number).toMatch(/^[A-Z0-9]+-000001$/);
    expect(sale).toMatchObject({ subtotal: '9000', discountTotal: '0', total: '9000', currency: 'MMK', registerName: 'Till 1', customer: null });
    expect(sale.items[0]).toMatchObject({ variantId: v, unitPrice: '4500', quantity: '2', lineTotal: '9000', unitCost: '100' });
    expect(sale.payments).toEqual([
      { method: 'CASH', amount: '5000', tendered: '10000', change: '5000', reference: null },
      { method: 'KBZPAY', amount: '4000', tendered: null, change: null, reference: 'TX123' },
    ]);
    expect(await stockOf(org, v)).toBe('48');
    const moves = (await get(org.token, `/inventory/movements?type=SALE`).expect(200)).body.data;
    expect(moves[0]).toMatchObject({ quantity: '-2', balanceAfter: '48', reference: { type: 'SALE', id: sale.id, number: sale.number } });
    expect((await get(org.token, `/sales/${sale.id}`).expect(200)).body.number).toBe(sale.number);
    expect((await get(org.token, `/sales?sessionId=${session.id}`).expect(200)).body.total).toBe(1);
  });

  it('prices discounts and cash rounding on the server and rejects a different expected total', async () => {
    const { org, v, session } = await ready();
    const w = await item(org, '1530', '10');
    const items = [
      { variantId: v, quantity: '2', discount: { type: 'PERCENT', value: '10' } },
      { variantId: w, quantity: '1' },
    ];
    // (9,000 − 900) + 1,530 = 9,630; 5% cart discount = 482 → 9,148.
    const cartDiscount = { type: 'PERCENT', value: '5' };
    const wrong = await sell(org.token, session.id, items, [cash('9148')], '9000', { cartDiscount }).expect(409);
    expect(wrong.body.error).toMatchObject({ code: 'TOTAL_MISMATCH', details: { total: '9148', discountTotal: '1382' } });
    await sell(org.token, session.id, items, [cash('9148')], '9148', { cartDiscount }).expect(201);

    await http().patch(api('/settings')).set(bearer(org.token)).send({ cashRoundingIncrement: 50 }).expect(200);
    const rounded = (await sell(org.token, session.id, [{ variantId: w, quantity: '1' }], [cash('1550')], '1550').expect(201)).body as SaleDto;
    expect(rounded).toMatchObject({ total: '1550', roundingAdjustment: '20' });
    // Not all cash: no rounding.
    await sell(org.token, session.id, [{ variantId: w, quantity: '1' }], [{ method: 'MPU', amount: '1530' }], '1530').expect(201);
  });

  it('checks payments', async () => {
    const { org, v, session } = await ready();
    const line = [{ variantId: v, quantity: '1' }];
    const code = async (payments: object[], status = 409) => (await sell(org.token, session.id, line, payments, '4500').expect(status)).body.error.code;
    expect(await code([cash('4000')])).toBe('PAYMENT_MISMATCH');
    expect(await code([cash('4500', '4000')])).toBe('PAYMENT_MISMATCH');
    expect(await code([{ method: 'CARD', amount: '4500', tendered: '5000' }])).toBe('PAYMENT_MISMATCH');
    expect(await code([{ method: 'WAVEPAY', amount: '4500' }])).toBe('REFERENCE_REQUIRED');
    expect(await code([cash('2000'), cash('2500')], 400)).toBe('VALIDATION_ERROR');
    await http().patch(api('/payment-methods/MPU')).set(bearer(org.token)).send({ enabled: false }).expect(200);
    expect(await code([{ method: 'MPU', amount: '4500' }], 400)).toBe('VALIDATION_ERROR');
    await sell(org.token, session.id, line, [{ method: 'CARD', amount: '4500' }], '4500').expect(201);
  });

  it('refuses discounts without discount.apply, archived items and missing stock', async () => {
    const { org, v } = await ready('1');
    const cashier = await seller(org);
    const session = (await open(cashier.token, await register(org, 'Till 9')).expect(201)).body as SessionDto;
    const discounted = await sell(cashier.token, session.id, [{ variantId: v, quantity: '1', discount: { type: 'FIXED', value: '500' } }], [cash('4000')], '4000').expect(409);
    expect(discounted.body.error.code).toBe('DISCOUNT_NOT_ALLOWED');

    const short = await sell(cashier.token, session.id, [{ variantId: v, quantity: '2' }], [cash('9000')], '9000').expect(409);
    expect(short.body.error).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: [{ variantId: v, requested: '2', available: '1' }] });

    const gone = await item(org, '100', '5');
    const product = (await get(org.token, `/variants/lookup?code=${(await get(org.token, `/inventory?storeId=${org.storeId}&pageSize=200`)).body.data.find((i: { variantId: string }) => i.variantId === gone).sku}`)).body.productId;
    await http().patch(api(`/products/${product}`)).set(bearer(org.token)).send({ status: 'ARCHIVED' }).expect(200);
    const archived = await sell(cashier.token, session.id, [{ variantId: gone, quantity: '1' }], [cash('100')], '100').expect(409);
    expect(archived.body.error).toMatchObject({ code: 'ARCHIVED_ITEM', details: { variantIds: [gone] } });
    // Nothing above took stock or used a number.
    expect(await stockOf(org, v)).toBe('1');
    const ok = (await sell(cashier.token, session.id, [{ variantId: v, quantity: '1' }], [cash('4500')], '4500').expect(201)).body as SaleDto;
    expect(ok.number).toMatch(/-000001$/);
  });

  it('only sells on your own open session', async () => {
    const { org, v, session } = await ready();
    const cashier = await seller(org);
    expect((await sell(cashier.token, session.id, [{ variantId: v, quantity: '1' }], [cash('4500')], '4500').expect(409)).body.error.code).toBe('SESSION_NOT_OWNED');
  });

  it('does not take stock for products that don’t track it, and snapshots the customer', async () => {
    const { org, session } = await ready();
    const wrap = await item(org, '500', undefined, { trackInventory: false });
    const customer = (await post(org.token, '/customers', { name: 'Ma Hla', phone: '09 7812 34567' }).expect(201)).body;
    expect((await post(org.token, '/customers', { name: 'Other', phone: '09781234567' }).expect(409)).body.error.code).toBe('DUPLICATE');
    expect((await get(org.token, '/customers?search=0978123').expect(200)).body.data[0].id).toBe(customer.id);
    const sale = (await sell(org.token, session.id, [{ variantId: wrap, quantity: '3' }], [cash('1500')], '1500', { customerId: customer.id }).expect(201)).body as SaleDto;
    expect(sale.customer).toEqual({ id: customer.id, name: 'Ma Hla', phone: '+959781234567' });
    expect(await prisma.stockMovement.count({ where: { saleId: sale.id } })).toBe(0);
  });

  it('returns the original sale for a retry and refuses a reused key with a different body', async () => {
    const { org, v, session } = await ready();
    const key = randomUUID();
    const first = (await sell(org.token, session.id, [{ variantId: v, quantity: '1' }], [cash('4500')], '4500', {}, key).expect(201)).body as SaleDto;
    const retry = await sell(org.token, session.id, [{ variantId: v, quantity: '1' }], [cash('4500')], '4500', {}, key).expect(200);
    expect(retry.body.id).toBe(first.id);
    expect((await sell(org.token, session.id, [{ variantId: v, quantity: '2' }], [cash('9000')], '9000', {}, key).expect(409)).body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await stockOf(org, v)).toBe('49');
    await post(org.token, '/sales', { sessionId: session.id, items: [{ variantId: v, quantity: '1' }], payments: [cash('4500')], expectedTotal: '4500' }).expect(400);
  });

  it('warns about reused payment references, and cashiers see only their own sales', async () => {
    const { org, v, session } = await ready();
    const sale = (await sell(org.token, session.id, [{ variantId: v, quantity: '1' }], [{ method: 'MMQR', amount: '4500', reference: 'QR-777' }], '4500').expect(201)).body as SaleDto;
    expect((await get(org.token, '/payments/reference-check?reference=qr-777').expect(200)).body).toMatchObject({ used: true, sales: [{ id: sale.id, method: 'MMQR' }] });
    expect((await get(org.token, '/payments/reference-check?reference=QR-778').expect(200)).body.used).toBe(false);
    const cashier = await seller(org);
    // The warning is organization-wide, but another cashier's sale isn't listed.
    expect((await get(cashier.token, '/payments/reference-check?reference=QR-777').expect(200)).body).toEqual({ used: true, sales: [] });
    await get(cashier.token, `/sales/${sale.id}`).expect(404);
    expect((await get(cashier.token, '/sales').expect(200)).body.total).toBe(0);
  });
});

describe('concurrency (Technical Plan §11.3)', () => {
  it('1. 20 parallel checkouts for the last unit: exactly one succeeds', async () => {
    const org = await registerOrg();
    const v = await item(org, '1000', '1');
    const session = (await open(org.token, await register(org)).expect(201)).body as SessionDto;
    const results = await Promise.all(Array.from({ length: 20 }, () => sell(org.token, session.id, [{ variantId: v, quantity: '1' }], [cash('1000')], '1000')));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'INSUFFICIENT_STOCK')).toBe(true);
    expect(await stockOf(org, v)).toBe('0');
    expect(await prisma.stockMovement.count({ where: { variantId: v, type: 'SALE' } })).toBe(1);
  });

  it('2. the same idempotency key 5 times in parallel: one sale, all five return it', async () => {
    const org = await registerOrg();
    const v = await item(org, '1000', '10');
    const session = (await open(org.token, await register(org)).expect(201)).body as SessionDto;
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => sell(org.token, session.id, [{ variantId: v, quantity: '1' }], [cash('1000')], '1000', {}, key)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await prisma.sale.count({ where: { organizationId: org.orgId } })).toBe(1);
  });

  it('3. checkout and close at the same moment never leave a sale on a closed session', async () => {
    const org = await registerOrg();
    const v = await item(org, '1000', '100');
    for (let round = 0; round < 5; round++) {
      const session = (await open(org.token, await register(org, `Race ${round}`)).expect(201)).body as SessionDto;
      const [sale, close] = await Promise.all([
        sell(org.token, session.id, [{ variantId: v, quantity: '1' }], [cash('1000')], '1000'),
        post(org.token, `/sessions/${session.id}/close`, { countedCash: '51000' }),
      ]);
      expect(close.status).toBe(200);
      const summary = (close.body as ClosedSessionDto).summary;
      if (sale.status === 201) expect(summary.salesCount).toBe(1);
      else {
        expect(sale.body.error.code).toBe('SESSION_NOT_OPEN');
        expect(summary.salesCount).toBe(0);
      }
    }
  });

  it('4. two users opening the same register at once get one session', async () => {
    const org = await registerOrg();
    const till = await register(org);
    const other = await seller(org);
    const results = await Promise.all([open(org.token, till), open(other.token, till)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.registerSession.count({ where: { registerId: till, status: 'OPEN' } })).toBe(1);
  });

  it('5. 50 parallel sales in one store are numbered 1–50 with no gaps', async () => {
    const org = await registerOrg();
    const v = await item(org, '100', '1000');
    const session = (await open(org.token, await register(org)).expect(201)).body as SessionDto;
    const results = await Promise.all(Array.from({ length: 50 }, () => sell(org.token, session.id, [{ variantId: v, quantity: '1' }], [cash('100')], '100')));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const numbers = results.map((r) => Number((r.body as SaleDto).number.split('-').pop())).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it('6. parallel adjustments and sales keep quantity = Σ movements', async () => {
    const org = await registerOrg();
    const v = await item(org, '100', '30');
    const session = (await open(org.token, await register(org)).expect(201)).body as SessionDto;
    await Promise.all([
      ...Array.from({ length: 20 }, () => sell(org.token, session.id, [{ variantId: v, quantity: '1' }], [cash('100')], '100')),
      ...Array.from({ length: 10 }, (_, i) =>
        post(org.token, '/inventory/adjustments', { storeId: org.storeId, reason: 'COUNT_CORRECTION', lines: [{ variantId: v, quantityChange: i % 2 ? '2' : '-1' }] }),
      ),
    ]);
    const [{ quantity }] = await prisma.inventory.findMany({ where: { variantId: v } });
    const moved = await prisma.stockMovement.aggregate({ where: { variantId: v }, _sum: { quantity: true } });
    expect(quantity.toString()).toBe(moved._sum.quantity!.toString());
    expect(quantity.gte(0)).toBe(true);
  });
});
