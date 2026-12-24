import type { INestApplication } from '@nestjs/common';
import type { InventoryItemDto, ProductDto, ReceiptDto, StockMovementDto } from '@zawyehtoo/shared';
import { PrismaService } from '../src/common/prisma';
import { bearer, createStore, createUser, http, loginStaff, R, registerOrg, startApp, type Org } from './helpers';

let app: INestApplication;
let prisma: PrismaService;
beforeAll(async () => {
  app = await startApp();
  prisma = app.get(PrismaService);
});
afterAll(() => app.close());

const api = (p: string) => `/api/v1${p}`;
const post = (token: string, p: string, body: object) => http().post(api(p)).set(bearer(token)).send(body);
const put = (token: string, p: string, body: object) => http().put(api(p)).set(bearer(token)).send(body);
const get = (token: string, p: string) => http().get(api(p)).set(bearer(token));

async function product(org: Org, name: string, cost = '100', extra: object = {}): Promise<string> {
  const res = await post(org.token, '/products', { name, variants: [{ price: '500', cost }], ...extra }).expect(201);
  return (res.body as ProductDto).variants[0].id;
}
const opening = (org: Org, variantId: string, quantity: string, storeId = org.storeId) =>
  post(org.token, '/inventory/opening', { storeId, lines: [{ variantId, quantity }] });
const adjust = (token: string, storeId: string, variantId: string, quantityChange: string, reason = 'COUNT_CORRECTION') =>
  post(token, '/inventory/adjustments', { storeId, reason, lines: [{ variantId, quantityChange }] });
async function stock(org: Org, variantId: string, storeId = org.storeId): Promise<InventoryItemDto> {
  const res = await get(org.token, `/inventory?storeId=${storeId}&pageSize=200`).expect(200);
  return (res.body.data as InventoryItemDto[]).find((i) => i.variantId === variantId)!;
}
/** PRD §5.6: for every store and variant, quantity = Σ movements, and each balanceAfter is the running sum. */
async function assertLedger(orgId: string) {
  const broken = await prisma.$queryRaw<unknown[]>`
    SELECT i."storeId", i."variantId", i.quantity, COALESCE(sum(m.quantity), 0) AS moved
    FROM "Inventory" i LEFT JOIN "StockMovement" m ON m."storeId" = i."storeId" AND m."variantId" = i."variantId"
    WHERE i."organizationId" = ${orgId}::uuid
    GROUP BY i.id HAVING i.quantity <> COALESCE(sum(m.quantity), 0)`;
  expect(broken).toEqual([]);
  const badBalances = await prisma.$queryRaw<unknown[]>`
    SELECT id FROM (
      SELECT id, "balanceAfter", sum(quantity) OVER (PARTITION BY "storeId", "variantId" ORDER BY "createdAt", id) AS running
      FROM "StockMovement" WHERE "organizationId" = ${orgId}::uuid) t
    WHERE "balanceAfter" <> running`;
  expect(badBalances).toEqual([]);
}

describe('opening stock', () => {
  it('records opening stock once per store and variant', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Cola', '900');
    const res = await opening(org, v, '24').expect(201);
    const [m] = res.body.movements as StockMovementDto[];
    expect(m).toMatchObject({ type: 'OPENING', quantity: '24', balanceAfter: '24', unitCost: '900', variant: { id: v, productName: 'Cola' } });
    expect((await stock(org, v)).quantity).toBe('24');

    const again = await opening(org, v, '5').expect(409);
    expect(again.body.error.code).toBe('OPENING_STOCK_EXISTS');
    // Another store is separate.
    await opening(org, v, '5', await createStore(org.token)).expect(201);
  });

  it('is refused once anything else has moved the stock', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Tea');
    await adjust(org.token, org.storeId, v, '3').expect(201);
    expect((await opening(org, v, '10').expect(409)).body.error.code).toBe('OPENING_STOCK_EXISTS');
  });

  it('validates lines: whole positive numbers, each item once, stock-tracked products only', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Rice');
    const service = await product(org, 'Gift wrap', '0', { trackInventory: false });
    const res = await post(org.token, '/inventory/opening', {
      storeId: org.storeId,
      lines: [
        { variantId: v, quantity: '1.5' },
        { variantId: v, quantity: '0' },
      ],
    }).expect(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(['lines.0.quantity', 'lines.1.quantity', 'lines.1.variantId']);
    const untracked = await opening(org, service, '1').expect(400);
    expect(untracked.body.error.details).toEqual([{ path: 'lines.0.variantId', message: 'Gift wrap doesn’t track stock' }]);
  });
});

describe('receiving', () => {
  it('adds stock, keeps the receipt, and sets the variant cost to the last unit cost', async () => {
    const org = await registerOrg();
    const a = await product(org, 'Cola', '900');
    const b = await product(org, 'Water', '300');
    const res = await post(org.token, '/inventory/receipts', {
      storeId: org.storeId,
      supplierName: 'City Mart Wholesale',
      reference: 'INV-0042',
      items: [
        { variantId: a, quantity: '24', unitCost: '950' },
        { variantId: b, quantity: '10', unitCost: '300' },
      ],
    }).expect(201);
    const receipt = res.body as ReceiptDto;
    expect(receipt).toMatchObject({ supplierName: 'City Mart Wholesale', reference: 'INV-0042', itemCount: 2, total: '25800.00' });
    expect(receipt.items!.map((i) => [i.variant.productName, i.quantity, i.unitCost, i.lineTotal])).toEqual([
      ['Cola', '24', '950', '22800.00'],
      ['Water', '10', '300', '3000.00'],
    ]);
    expect((await get(org.token, `/products/${(await get(org.token, '/variants/lookup?code=' + (await stock(org, a)).sku)).body.productId}`)).body.variants[0].cost).toBe('950');
    expect((await stock(org, a)).quantity).toBe('24');

    const moves = (await get(org.token, `/inventory/movements?storeId=${org.storeId}&type=RECEIVE`).expect(200)).body.data as StockMovementDto[];
    expect(moves).toHaveLength(2);
    expect(moves[0].reference).toEqual({ type: 'RECEIPT', id: receipt.id });
    expect((await get(org.token, `/inventory/receipts/${receipt.id}`).expect(200)).body.items).toHaveLength(2);
    expect((await get(org.token, '/inventory/receipts').expect(200)).body).toMatchObject({ total: 1, data: [{ id: receipt.id, itemCount: 2 }] });
  });

  it('hides costs from users without product.view_cost', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Cola', '900');
    const { body } = await post(org.token, '/inventory/receipts', { storeId: org.storeId, items: [{ variantId: v, quantity: '2', unitCost: '950' }] }).expect(201);
    const cashier = await loginStaff((await createUser(org.token, { roles: [{ roleId: R.CASHIER, storeId: org.storeId }] })).loginId);
    const receipt = (await get(cashier, `/inventory/receipts/${body.id}`).expect(200)).body as ReceiptDto;
    expect(receipt.total).toBeNull();
    expect(receipt.items![0]).toMatchObject({ quantity: '2', unitCost: null, lineTotal: null });
    const item = (await get(cashier, `/inventory?storeId=${org.storeId}`).expect(200)).body.data[0] as InventoryItemDto;
    expect(item).toMatchObject({ quantity: '2', cost: null, value: null });
    await post(cashier, '/inventory/receipts', { storeId: org.storeId, items: [{ variantId: v, quantity: '1', unitCost: '1' }] }).expect(403);
  });
});

describe('Idempotency-Key on receive and adjust', () => {
  it('applies a retried request once and refuses a reused key with a different body', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Rice');
    const keyed = (p: string, body: object, key: string) => post(org.token, p, body).set('Idempotency-Key', key);
    const receipt = { storeId: org.storeId, items: [{ variantId: v, quantity: '5', unitCost: '100' }] };
    const received = await Promise.all([1, 2, 3].map(() => keyed('/inventory/receipts', receipt, 'receive-key-1')));
    expect(received.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(received.map((r) => r.body.id)).size).toBe(1);

    const change = { storeId: org.storeId, reason: 'DAMAGED', lines: [{ variantId: v, quantityChange: '-1' }] };
    const first = (await keyed('/inventory/adjustments', change, 'adjust-key-1').expect(201)).body.movements as StockMovementDto[];
    const retry = (await keyed('/inventory/adjustments', change, 'adjust-key-1').expect(201)).body.movements as StockMovementDto[];
    expect(retry.map((m) => m.id)).toEqual(first.map((m) => m.id));
    expect((await stock(org, v)).quantity).toBe('4');

    const reused = await keyed('/inventory/adjustments', { ...change, reason: 'EXPIRED' }, 'adjust-key-1').expect(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    await keyed('/inventory/adjustments', change, 'bad').expect(400);
    await assertLedger(org.orgId);
  });
});

describe('adjustments', () => {
  it('moves stock both ways with a reason, and never below zero by default', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Eggs');
    await opening(org, v, '10').expect(201);
    const out = (await adjust(org.token, org.storeId, v, '-3', 'DAMAGED').expect(201)).body.movements[0] as StockMovementDto;
    expect(out).toMatchObject({ type: 'ADJUSTMENT_OUT', quantity: '-3', balanceAfter: '7', reason: 'DAMAGED' });
    expect((await adjust(org.token, org.storeId, v, '+2').expect(201)).body.movements[0]).toMatchObject({ type: 'ADJUSTMENT_IN', balanceAfter: '9' });

    const tooMany = await adjust(org.token, org.storeId, v, '-10').expect(409);
    expect(tooMany.body.error).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: [{ variantId: v, requested: '10', available: '9' }] });
    expect((await stock(org, v)).quantity).toBe('9');
  });

  it('allows negative stock when the business turns it on', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Bread');
    await http().patch(api('/settings')).set(bearer(org.token)).send({ allowNegativeStock: true }).expect(200);
    expect((await adjust(org.token, org.storeId, v, '-2').expect(201)).body.movements[0].balanceAfter).toBe('-2');
    expect((await stock(org, v)).status).toBe('OUT');
  });

  it('requires a note for Other, and rejects a zero change', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Milk');
    const res = await post(org.token, '/inventory/adjustments', { storeId: org.storeId, reason: 'OTHER', lines: [{ variantId: v, quantityChange: '0' }] }).expect(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(['lines.0.quantityChange', 'note']);
    await post(org.token, '/inventory/adjustments', { storeId: org.storeId, reason: 'OTHER', note: 'Sample for staff', lines: [{ variantId: v, quantityChange: '1' }] }).expect(201);
  });

  it('is store-scoped', async () => {
    const org = await registerOrg();
    const other = await createStore(org.token);
    const v = await product(org, 'Soap');
    const staff = await loginStaff((await createUser(org.token, { roles: [{ roleId: R.INVENTORY_STAFF, storeId: org.storeId }] })).loginId);
    await adjust(staff, org.storeId, v, '5').expect(201);
    expect((await adjust(staff, other, v, '5').expect(403)).body.error.code).toBe('STORE_ACCESS_DENIED');
    await adjust(org.token, other, v, '1').expect(201);
    const seen = (await get(staff, '/inventory/movements').expect(200)).body as { total: number; data: StockMovementDto[] };
    expect(seen.total).toBe(1);
    expect(seen.data[0].store.id).toBe(org.storeId);
  });
});

describe('inventory list and thresholds', () => {
  it('lists tracked variants with status, value, search and the low-stock filter', async () => {
    const org = await registerOrg();
    const cola = await product(org, 'Cola', '900');
    const tea = await product(org, 'Green tea', '200');
    const empty = await product(org, 'Coffee');
    await product(org, 'Delivery fee', '0', { trackInventory: false });
    await opening(org, cola, '3').expect(201);
    await opening(org, tea, '50').expect(201);
    await put(org.token, '/inventory/thresholds', { storeId: org.storeId, variantId: cola, lowStockThreshold: '5' }).expect(200);
    await put(org.token, '/inventory/thresholds', { storeId: org.storeId, variantId: empty, lowStockThreshold: '2' }).expect(200);

    const all = (await get(org.token, `/inventory?storeId=${org.storeId}`).expect(200)).body as { total: number; data: InventoryItemDto[] };
    expect(all.data.map((i) => [i.productName, i.quantity, i.lowStockThreshold, i.status, i.value])).toEqual([
      ['Coffee', '0', '2', 'OUT', '0.00'],
      ['Cola', '3', '5', 'LOW', '2700.00'],
      ['Green tea', '50', null, 'OK', '10000.00'],
    ]);
    const low = (await get(org.token, `/inventory?storeId=${org.storeId}&lowStock=true`).expect(200)).body.data as InventoryItemDto[];
    expect(low.map((i) => i.productName)).toEqual(['Coffee', 'Cola']);
    const found = (await get(org.token, `/inventory?storeId=${org.storeId}&search=tea`).expect(200)).body.data as InventoryItemDto[];
    expect(found.map((i) => i.productName)).toEqual(['Green tea']);

    await put(org.token, '/inventory/thresholds', { storeId: org.storeId, variantId: cola, lowStockThreshold: null }).expect(200);
    expect((await stock(org, cola)).status).toBe('OK');
  });
});

describe('audit entries', () => {
  it('name the items of every stock change', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Cola', '900');
    const item = `Cola (${(await stock(org, v)).sku})`;
    await opening(org, v, '3').expect(201);
    await adjust(org.token, org.storeId, v, '-1').expect(201);
    await post(org.token, '/inventory/receipts', { storeId: org.storeId, items: [{ variantId: v, quantity: '2', unitCost: '900' }] }).expect(201);
    await put(org.token, '/inventory/thresholds', { storeId: org.storeId, variantId: v, lowStockThreshold: '5' }).expect(200);

    const after = async (action: string) => (await get(org.token, `/audit-logs?action=${action}`).expect(200)).body.data[0].after;
    expect((await after('inventory.opening')).lines).toEqual([{ variantId: v, quantity: '3', item }]);
    expect((await after('inventory.adjusted')).lines).toEqual([{ variantId: v, quantityChange: '-1', item }]);
    expect((await after('inventory.received')).items).toEqual([{ variantId: v, quantity: '2', unitCost: '900', item }]);
    expect(await after('inventory.threshold_set')).toEqual({ name: item, lowStockThreshold: '5' });
  });
});

describe('M3 exit criteria', () => {
  it('keeps quantity = Σ movements after a random sequence of operations', async () => {
    const org = await registerOrg();
    const stores = [org.storeId, await createStore(org.token)];
    const variants = await Promise.all(['A', 'B', 'C'].map((n) => product(org, `Item ${n}`)));
    const expected = new Map<string, number>();
    let seed = 42;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);

    for (let i = 0; i < 80; i++) {
      const storeId = stores[rand(2)];
      const variantId = variants[rand(3)];
      const key = `${storeId}:${variantId}`;
      const have = expected.get(key);
      const op = rand(3);
      if (have === undefined && op === 0) {
        const q = 1 + rand(20);
        await opening(org, variantId, String(q), storeId).expect(201);
        expected.set(key, q);
      } else if (op === 1) {
        const q = 1 + rand(10);
        await post(org.token, '/inventory/receipts', { storeId, items: [{ variantId, quantity: String(q), unitCost: String(100 + rand(50)) }] }).expect(201);
        expected.set(key, (have ?? 0) + q);
      } else {
        const change = rand(15) - 10 || 1;
        const res = await adjust(org.token, storeId, variantId, String(change));
        if ((have ?? 0) + change < 0) {
          expect(res.status).toBe(409);
        } else {
          expect(res.status).toBe(201);
          expected.set(key, (have ?? 0) + change);
        }
      }
    }
    for (const [key, quantity] of expected) {
      const [storeId, variantId] = key.split(':');
      expect((await stock(org, variantId, storeId)).quantity).toBe(String(quantity));
    }
    await assertLedger(org.orgId);
  });

  it('never oversells under concurrency: 20 parallel takes of the last 5 units', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Last units');
    await opening(org, v, '5').expect(201);
    const results = await Promise.all(Array.from({ length: 20 }, () => adjust(org.token, org.storeId, v, '-1')));
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'INSUFFICIENT_STOCK')).toBe(true);
    expect((await stock(org, v)).quantity).toBe('0');
    await assertLedger(org.orgId);
  });

  it('keeps the ledger consistent with parallel ins and outs on several variants', async () => {
    const org = await registerOrg();
    const [a, b] = await Promise.all([product(org, 'A'), product(org, 'B')]);
    await post(org.token, '/inventory/opening', { storeId: org.storeId, lines: [{ variantId: a, quantity: '10' }, { variantId: b, quantity: '10' }] }).expect(201);
    // Multi-line adjustments in both orders would deadlock without the variant-id ordering.
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        post(org.token, '/inventory/adjustments', {
          storeId: org.storeId,
          reason: 'COUNT_CORRECTION',
          lines: i % 2 ? [{ variantId: a, quantityChange: '-1' }, { variantId: b, quantityChange: '2' }] : [{ variantId: b, quantityChange: '-1' }, { variantId: a, quantityChange: '1' }],
        }),
      ),
    ).then((rs) => rs.forEach((r) => expect([201, 409]).toContain(r.status)));
    await assertLedger(org.orgId);
    const [sa, sb] = [await stock(org, a), await stock(org, b)];
    expect(Number(sa.quantity)).toBeGreaterThanOrEqual(0);
    expect(Number(sb.quantity)).toBeGreaterThanOrEqual(0);
  });

  it('accepts only one of several parallel opening-stock requests', async () => {
    const org = await registerOrg();
    const v = await product(org, 'Opening race');
    const results = await Promise.all(Array.from({ length: 5 }, () => opening(org, v, '7')));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect((await stock(org, v)).quantity).toBe('7');
    await assertLedger(org.orgId);
  });
});
