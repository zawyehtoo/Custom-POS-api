import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type {
  DashboardDto,
  InventoryReportDto,
  Paginated,
  ProductDto,
  SaleDto,
  SalesReportDto,
  SALES_REPORT_GROUPS,
  SessionsReportDto,
} from '@zawyehtoo/shared';
import { PrismaService } from '../src/common/prisma';
import { bearer, createStore, createUser, http, loginStaff, registerOrg, startApp, type Org } from './helpers';

// M6: dashboard and reports (PRD §5.2, §5.10; Technical Plan Part 2 §7.3).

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

/** YYYY-MM-DD in Yangon, `offset` days from today. */
const yangonDay = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Yangon' });
const sum = (xs: (string | number | null)[]) => xs.reduce<number>((a, x) => a + Number(x ?? 0), 0);

async function item(org: Org, price: string, opts: { name?: string; stock?: string; cost?: string } = {}) {
  const p = (
    await post(org.token, '/products', {
      name: opts.name ?? `Item ${randomUUID().slice(0, 6)}`,
      trackInventory: !!opts.stock,
      variants: [{ price, cost: opts.cost ?? '400' }],
    }).expect(201)
  ).body as ProductDto;
  const variantId = p.variants[0].id;
  if (opts.stock) await post(org.token, '/inventory/opening', { storeId: org.storeId, lines: [{ variantId, quantity: opts.stock }] }).expect(201);
  return variantId;
}

async function openTill(org: Org, token: string, storeId = org.storeId) {
  const registerId = (await post(org.token, '/registers', { storeId, name: `Till ${randomUUID().slice(0, 4)}` }).expect(201)).body.id;
  return (await post(token, `/registers/${registerId}/sessions/open`, { openingCash: '10000' }).expect(201)).body.id as string;
}

const sell = (token: string, sessionId: string, items: object[], payments: object[], expectedTotal: string, extra: object = {}) =>
  post(token, '/sales', { sessionId, items, payments, expectedTotal, ...extra }, randomUUID())
    .expect(201)
    .then((r) => r.body as SaleDto);
const cash = (amount: string) => ({ method: 'CASH', amount });

async function staff(org: Org, permissions: string[], storeIds = [org.storeId]) {
  const role = await post(org.token, '/roles', { name: `Role ${randomUUID().slice(0, 6)}`, storeScoped: true, permissions }).expect(201);
  const user = await createUser(org.token, { roles: storeIds.map((storeId) => ({ roleId: role.body.id, storeId })) });
  return { token: await loginStaff(user.loginId), userId: user.id };
}
const SELLER = ['pos.access', 'sale.create', 'sale.view', 'register.open', 'register.close', 'product.view', 'store.view'];

/** Two stores, discounts, cash rounding and split payments. */
async function shop() {
  const org = await registerOrg();
  const storeB = await createStore(org.token);
  const water = await item(org, '4500', { name: 'ရေသန့် 1L' });
  const tea = await item(org, '1530', { name: 'Tea, green' });
  const ownerSession = await openTill(org, org.token);
  const sales: SaleDto[] = [];
  // (9,000 − 900) + 1,530 = 9,630; 5% cart discount = 482 → 9,148.
  sales.push(
    await sell(org.token, ownerSession, [{ variantId: water, quantity: '2', discount: { type: 'PERCENT', value: '10' } }, { variantId: tea, quantity: '1' }], [cash('9148')], '9148', {
      cartDiscount: { type: 'PERCENT', value: '5' },
    }),
  );
  await http().patch(api('/settings')).set(bearer(org.token)).send({ cashRoundingIncrement: 50 }).expect(200);
  sales.push(await sell(org.token, ownerSession, [{ variantId: tea, quantity: '1' }], [cash('1550')], '1550')); // rounding +20
  sales.push(await sell(org.token, ownerSession, [{ variantId: water, quantity: '1' }], [cash('2000'), { method: 'KBZPAY', amount: '2500', reference: 'KBZ-1' }], '4500'));
  const sellerB = await staff(org, SELLER, [storeB]);
  sales.push(await sell(sellerB.token, await openTill(org, sellerB.token, storeB), [{ variantId: water, quantity: '1' }], [{ method: 'MPU', amount: '4500' }], '4500'));
  return { org, storeB, water, tea, sales, sellerB };
}

describe('sales report', () => {
  it('reconciles every grouping with the totals and with the sales list for the same dates', async () => {
    const { org, sales } = await shop();
    const [from, to] = [yangonDay(-1), yangonDay()];
    const report = (groupBy: (typeof SALES_REPORT_GROUPS)[number]) =>
      get(org.token, `/reports/sales?groupBy=${groupBy}&from=${from}&to=${to}`)
        .expect(200)
        .then((r) => r.body as SalesReportDto);

    const day = await report('day');
    // Gross 9,000 + 1,530 + 1,530 + 4,500 + 4,500 = 21,060; discounts 900 + 482 = 1,382; net 19,678; rounding 20.
    expect(day.totals).toMatchObject({ transactions: 4, grossSales: '21060', discounts: '1382', netSales: '19678', roundingAdjustment: '20', collected: '19698' });

    for (const groupBy of ['day', 'store', 'cashier', 'product'] as const) {
      const r = await report(groupBy);
      expect([groupBy, sum(r.rows.map((x) => x.grossSales)), sum(r.rows.map((x) => x.discounts)), sum(r.rows.map((x) => x.netSales))]).toEqual([groupBy, 21060, 1382, 19678]);
      if (groupBy !== 'product') expect(sum(r.rows.map((x) => x.transactions))).toBe(4);
    }
    const product = await report('product');
    expect(product.rows.find((r) => r.label === 'ရေသန့် 1L')).toMatchObject({ transactions: 3, quantity: '4', grossSales: '18000', discounts: '1305' }); // 900 line + 405 of the cart discount
    expect(product.totals.quantity).toBe('6');

    const methods = await report('paymentMethod');
    expect(Object.fromEntries(methods.rows.map((r) => [r.key, r.collected]))).toEqual({ CASH: '12698', MPU: '4500', KBZPAY: '2500' });
    expect(sum(methods.rows.map((r) => r.collected))).toBe(19698); // net + rounding

    const store = await report('store');
    expect(store.rows.map((r) => r.transactions).sort()).toEqual([1, 3]);

    // The sales list for the same business days (Yangon is UTC+6:30).
    const list = (await get(org.token, `/sales?pageSize=200&from=${encodeURIComponent(`${from}T00:00:00+06:30`)}&to=${encodeURIComponent(`${yangonDay(1)}T00:00:00+06:30`)}`).expect(200))
      .body as Paginated<SaleDto>;
    expect(list.total).toBe(day.totals.transactions);
    expect(sum(list.data.map((s) => s.total))).toBe(Number(day.totals.netSales) + Number(day.totals.roundingAdjustment));
    expect(list.data.map((s) => s.id).sort()).toEqual(sales.map((s) => s.id).sort());
  });

  it("puts a sale on its store's business day, not the UTC day", async () => {
    const org = await registerOrg();
    const v = await item(org, '1000');
    const sale = await sell(org.token, await openTill(org, org.token), [{ variantId: v, quantity: '1' }], [cash('1000')], '1000');
    // 18:00 UTC on 10 January is 00:30 on 11 January in Yangon.
    await prisma.sale.update({ where: { id: sale.id }, data: { createdAt: new Date('2026-01-10T18:00:00Z') } });
    const r = (await get(org.token, '/reports/sales?groupBy=day&from=2026-01-10&to=2026-01-11').expect(200)).body as SalesReportDto;
    expect(r.rows.map((x) => [x.key, x.transactions])).toEqual([['2026-01-11', 1]]);
    const jan10 = (await get(org.token, '/reports/sales?from=2026-01-10&to=2026-01-10').expect(200)).body as SalesReportDto;
    expect(jan10.totals.transactions).toBe(0);
  });

  it('exports CSV with a byte-order mark, Burmese text and formula-safe cells', async () => {
    const { org } = await shop();
    const day = yangonDay();
    const res = await get(org.token, `/reports/sales?groupBy=product&from=${day}&to=${day}&format=csv`).expect(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="sales-by-product-${day}-to-${day}.csv"`);
    const body = res.text;
    expect(body.charCodeAt(0)).toBe(0xfeff);
    const lines = body.slice(1).trimEnd().split('\r\n');
    expect(lines[0]).toBe('Product,SKU,Sales,Quantity,Gross sales,Discounts,Net sales');
    expect(lines).toContainEqual(expect.stringMatching(/^ရေသန့် 1L,[A-Z0-9]+,3,4,18000,1305,16695$/));
    expect(lines).toContainEqual(expect.stringMatching(/^"Tea, green",/));
    expect(lines.at(-1)).toBe('Total,,4,6,21060,1382,19678');

    const session = (await get(org.token, '/sessions/current').expect(200)).body.session.id as string;
    const formula = await item(org, '100', { name: '=SUM(A1)' });
    await sell(org.token, session, [{ variantId: formula, quantity: '1' }], [{ method: 'CARD', amount: '100' }], '100');
    const csv = (await get(org.token, `/reports/sales?groupBy=product&from=${day}&to=${day}&format=csv`).expect(200)).text;
    expect(csv).toContain("\r\n'=SUM(A1),");
  });
});

describe('dashboard', () => {
  it('shows today, a daily series, stores, payment methods and low stock', async () => {
    const { org, storeB } = await shop();
    const low = await item(org, '800', { name: 'Low item', stock: '3' });
    await http().put(api('/inventory/thresholds')).set(bearer(org.token)).send({ storeId: org.storeId, variantId: low, lowStockThreshold: '5' }).expect(200);

    const d = (await get(org.token, `/dashboard?from=${yangonDay(-6)}&to=${yangonDay()}`).expect(200)).body as DashboardDto;
    expect(d.today).toEqual({ netSales: '19678', transactions: 4 });
    expect(d.series).toHaveLength(7);
    expect(d.series.at(-1)).toEqual({ date: yangonDay(), netSales: '19678', transactions: 4 });
    expect(d.series.slice(0, 6).every((p) => p.transactions === 0 && p.netSales === '0')).toBe(true);
    expect(d.byStore.find((s) => s.storeId === storeB)).toMatchObject({ netSales: '4500', transactions: 1 });
    expect(d.byPaymentMethod.find((m) => m.method === 'KBZPAY')).toEqual({ method: 'KBZPAY', amount: '2500', count: 1 });
    expect(d.lowStock).toEqual({ count: 1, top: [expect.objectContaining({ variantId: low, name: 'Low item', quantity: '3', threshold: '5' })] });

    const onlyB = (await get(org.token, `/dashboard?storeId=${storeB}&from=${yangonDay()}&to=${yangonDay()}`).expect(200)).body as DashboardDto;
    expect(onlyB.today).toEqual({ netSales: '4500', transactions: 1 });
    expect(onlyB.lowStock.count).toBe(0);
  });

  it('validates the date range', async () => {
    const org = await registerOrg();
    const bad = await get(org.token, '/dashboard?from=2026-12-08&to=2026-12-01').expect(400);
    expect(bad.body.error.details).toEqual([{ path: 'to', message: 'Must be on or after the start date' }]);
    await get(org.token, '/dashboard?from=2025-01-01&to=2026-12-01').expect(400);
    await get(org.token, '/dashboard').expect(400);
  });
});

describe('inventory and session reports', () => {
  it('lists stock per store, with value at cost only for people who may see cost', async () => {
    const org = await registerOrg();
    const v = await item(org, '1000', { name: 'Soap', stock: '3', cost: '400' });
    await http().put(api('/inventory/thresholds')).set(bearer(org.token)).send({ storeId: org.storeId, variantId: v, lowStockThreshold: '5' }).expect(200);
    await item(org, '1000', { name: 'Rice', stock: '10', cost: '700' });

    const r = (await get(org.token, '/reports/inventory').expect(200)).body as InventoryReportDto;
    expect(r.rows.map((x) => [x.name, x.quantity, x.low, x.value])).toEqual([
      ['Rice', '10', false, '7000'],
      ['Soap', '3', true, '1200'],
    ]);
    expect(r.totals).toEqual({ lines: 2, lowCount: 1, quantity: '13', value: '8200' });
    expect((await get(org.token, '/reports/inventory?lowOnly=true').expect(200)).body.rows).toHaveLength(1);

    const noCost = await staff(org, ['report.view', 'store.view']);
    const plain = (await get(noCost.token, '/reports/inventory').expect(200)).body as InventoryReportDto;
    expect(plain.rows[0]).not.toHaveProperty('value');
    expect(plain.totals).not.toHaveProperty('value');
  });

  it('shows expected, counted and difference for closed sessions', async () => {
    const org = await registerOrg();
    const v = await item(org, '2000');
    const session = await openTill(org, org.token);
    await sell(org.token, session, [{ variantId: v, quantity: '1' }], [cash('2000')], '2000');
    await post(org.token, `/sessions/${session}/close`, { countedCash: '11700' }).expect(200);
    await openTill(org, org.token); // still open: listed, not in the totals

    const r = (await get(org.token, `/reports/sessions?from=${yangonDay()}&to=${yangonDay()}`).expect(200)).body as SessionsReportDto;
    expect(r.rows.map((x) => x.status).sort()).toEqual(['CLOSED', 'OPEN']);
    expect(r.rows.find((x) => x.id === session)).toMatchObject({ expectedCash: '12000', countedCash: '11700', difference: '-300', timezone: 'Asia/Yangon' });
    expect(r.totals).toEqual({ sessions: 1, expectedCash: '12000', countedCash: '11700', difference: '-300' });
    const csv = (await get(org.token, `/reports/sessions?from=${yangonDay()}&to=${yangonDay()}&format=csv`).expect(200)).text;
    expect(csv.slice(1).split('\r\n')[0]).toBe('Store,Register,Opened by,Opened,Closed,Status,Opening cash,Expected cash,Counted cash,Difference');
    expect(csv).toContain('Total (closed sessions),,,,,,,12000,11700,-300');
  });
});

describe('report permissions', () => {
  it('limits reports to the stores where the user holds report.view, and CSV to report.export', async () => {
    const { org, storeB } = await shop();
    const day = yangonDay();
    const viewerA = await staff(org, ['report.view', 'store.view']);
    const r = (await get(viewerA.token, `/reports/sales?from=${day}&to=${day}`).expect(200)).body as SalesReportDto;
    expect(r.totals.transactions).toBe(3); // store A only
    expect((await get(viewerA.token, `/reports/sales?storeId=${storeB}&from=${day}&to=${day}`).expect(403)).body.error.code).toBe('STORE_ACCESS_DENIED');
    expect((await get(viewerA.token, `/reports/sales?from=${day}&to=${day}&format=csv`).expect(403)).body.error.code).toBe('FORBIDDEN');

    const exporter = await staff(org, ['report.view', 'report.export', 'store.view']);
    await get(exporter.token, `/reports/sales?from=${day}&to=${day}&format=csv`).expect(200);

    const cashier = await staff(org, SELLER);
    await get(cashier.token, `/reports/sales?from=${day}&to=${day}`).expect(403);
    await get(cashier.token, `/dashboard?from=${day}&to=${day}`).expect(403);
    await get(org.token, `/reports/sales?storeId=${randomUUID()}&from=${day}&to=${day}`).expect(404);
  });
});
