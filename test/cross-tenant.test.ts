import type { INestApplication } from '@nestjs/common';
import { bearer, createUser, http, registerOrg, startApp, type Org, R } from './helpers';

/**
 * Cross-tenant suite (BR-020, Technical Plan Part 2 §11.2): organization B's Owner uses
 * organization A's ids against every endpoint and must get 404, never data or 403.
 * Add a row here for every new endpoint that takes an id; the coverage test fails otherwise.
 */

interface Resources {
  storeId: string;
  registerId: string;
  userId: string;
  roleId: string;
  productId: string;
  variantId: string;
  barcodeId: string;
  categoryId: string;
  brandId: string;
  receiptId: string;
  sessionId: string;
  saleId: string;
  customerId: string;
  /** Organization B's own session, for checkout reference cases. */
  bSessionId: string;
  /** Organization B's own product and variant, for reference cases. */
  bProductId: string;
  bVariantId: string;
}

type Call = { method: 'get' | 'post' | 'patch' | 'put' | 'delete'; path: string; body?: object; headers?: Record<string, string> };

const CASES: Record<string, (r: Resources) => Call> = {
  'GET /stores/:id': (r) => ({ method: 'get', path: `/stores/${r.storeId}` }),
  'PATCH /stores/:id': (r) => ({ method: 'patch', path: `/stores/${r.storeId}`, body: { name: 'Hijack' } }),
  'PATCH /registers/:id': (r) => ({ method: 'patch', path: `/registers/${r.registerId}`, body: { name: 'Hijack' } }),
  'GET /users/:id': (r) => ({ method: 'get', path: `/users/${r.userId}` }),
  'PATCH /users/:id': (r) => ({ method: 'patch', path: `/users/${r.userId}`, body: { name: 'Hijack' } }),
  'PUT /users/:id/roles': (r) => ({ method: 'put', path: `/users/${r.userId}/roles`, body: { roles: [{ roleId: R.ACCOUNTANT }] } }),
  'POST /users/:id/deactivate': (r) => ({ method: 'post', path: `/users/${r.userId}/deactivate` }),
  'POST /users/:id/activate': (r) => ({ method: 'post', path: `/users/${r.userId}/activate` }),
  'GET /roles/:id': (r) => ({ method: 'get', path: `/roles/${r.roleId}` }),
  'PATCH /roles/:id': (r) => ({ method: 'patch', path: `/roles/${r.roleId}`, body: { name: 'Hijack' } }),
  'POST /roles/:id/deactivate': (r) => ({ method: 'post', path: `/roles/${r.roleId}/deactivate` }),
  'POST /roles/:id/activate': (r) => ({ method: 'post', path: `/roles/${r.roleId}/activate` }),
  'POST /users/:id/reset-password': (r) => ({ method: 'post', path: `/users/${r.userId}/reset-password`, body: { newPassword: 'hijacked1' } }),
  'PATCH /categories/:id': (r) => ({ method: 'patch', path: `/categories/${r.categoryId}`, body: { name: 'Hijack' } }),
  'PATCH /brands/:id': (r) => ({ method: 'patch', path: `/brands/${r.brandId}`, body: { name: 'Hijack' } }),
  'GET /products/:id': (r) => ({ method: 'get', path: `/products/${r.productId}` }),
  'PATCH /products/:id': (r) => ({ method: 'patch', path: `/products/${r.productId}`, body: { name: 'Hijack' } }),
  'POST /products/:id/variants': (r) => ({ method: 'post', path: `/products/${r.productId}/variants`, body: { name: 'Hijack', price: '1' } }),
  'PATCH /variants/:id': (r) => ({ method: 'patch', path: `/variants/${r.variantId}`, body: { price: '1' } }),
  'POST /variants/:id/barcodes': (r) => ({ method: 'post', path: `/variants/${r.variantId}/barcodes`, body: {} }),
  'DELETE /variants/:id/barcodes/:barcodeId': (r) => ({ method: 'delete', path: `/variants/${r.variantId}/barcodes/${r.barcodeId}` }),
  'GET /inventory/receipts/:id': (r) => ({ method: 'get', path: `/inventory/receipts/${r.receiptId}` }),
  'POST /registers/:id/sessions/open': (r) => ({ method: 'post', path: `/registers/${r.registerId}/sessions/open`, body: { openingCash: '0' } }),
  'GET /sessions/:id': (r) => ({ method: 'get', path: `/sessions/${r.sessionId}` }),
  'POST /sessions/:id/cash-movements': (r) => ({
    method: 'post',
    path: `/sessions/${r.sessionId}/cash-movements`,
    body: { type: 'PAID_OUT', amount: '1', reason: 'Hijack' },
    headers: { 'Idempotency-Key': 'xtenant-cash-1' },
  }),
  'POST /sessions/:id/close': (r) => ({ method: 'post', path: `/sessions/${r.sessionId}/close`, body: { countedCash: '0' } }),
  'POST /sessions/:id/force-close': (r) => ({ method: 'post', path: `/sessions/${r.sessionId}/force-close`, body: { countedCash: '0', note: 'Hijack' } }),
  'GET /sales/:id': (r) => ({ method: 'get', path: `/sales/${r.saleId}` }),
  'GET /customers/:id': (r) => ({ method: 'get', path: `/customers/${r.customerId}` }),
  'PATCH /customers/:id': (r) => ({ method: 'patch', path: `/customers/${r.customerId}`, body: { name: 'Hijacked' } }),
  'GET /customers/:id/sales': (r) => ({ method: 'get', path: `/customers/${r.customerId}/sales` }),
};

/** Stock writes, once with A's store and B's variant, once with B's store and A's variant. */
const stockWrites = (r: Resources, bStoreId: string) => {
  const cases: Record<string, Call> = {};
  for (const [label, storeId, variantId] of [
    ['storeId', r.storeId, r.bVariantId],
    ['variantId', bStoreId, r.variantId],
  ]) {
    cases[`POST /inventory/opening (${label})`] = { method: 'post', path: '/inventory/opening', body: { storeId, lines: [{ variantId, quantity: '1' }] } };
    cases[`POST /inventory/receipts (${label})`] = {
      method: 'post',
      path: '/inventory/receipts',
      body: { storeId, items: [{ variantId, quantity: '1', unitCost: '1' }] },
    };
    cases[`POST /inventory/adjustments (${label})`] = {
      method: 'post',
      path: '/inventory/adjustments',
      body: { storeId, reason: 'DAMAGED', lines: [{ variantId, quantityChange: '1' }] },
    };
    cases[`PUT /inventory/thresholds (${label})`] = { method: 'put', path: '/inventory/thresholds', body: { storeId, variantId, lowStockThreshold: '1' } };
  }
  return cases;
};

/** Endpoints that take another organization's id in the body or query rather than the path. */
const REFERENCE_CASES: Record<string, (r: Resources) => Call> = {
  'GET /registers?storeId': (r) => ({ method: 'get', path: `/registers?storeId=${r.storeId}` }),
  'POST /registers (storeId)': (r) => ({ method: 'post', path: '/registers', body: { storeId: r.storeId, name: 'Hijack' } }),
  'POST /users (role storeId)': (r) => ({
    method: 'post',
    path: '/users',
    body: { name: 'X', usernameSuffix: 'hijack', password: 'temporary1', roles: [{ roleId: R.CASHIER, storeId: r.storeId }] },
  }),
  'POST /users (custom roleId)': (r) => ({
    method: 'post',
    path: '/users',
    body: { name: 'X', usernameSuffix: 'hijack2', password: 'temporary1', roles: [{ roleId: r.roleId }] },
  }),
  'POST /products (categoryId)': (r) => ({ method: 'post', path: '/products', body: { name: 'X', categoryId: r.categoryId, variants: [{ price: '1' }] } }),
  'POST /products (brandId)': (r) => ({ method: 'post', path: '/products', body: { name: 'X', brandId: r.brandId, variants: [{ price: '1' }] } }),
  'PATCH /products/:id (categoryId)': (r) => ({ method: 'patch', path: `/products/${r.bProductId}`, body: { categoryId: r.categoryId } }),
  'GET /variants/search?storeId': (r) => ({ method: 'get', path: `/variants/search?q=x&storeId=${r.storeId}` }),
  'GET /variants/lookup (A barcode)': () => ({ method: 'get', path: '/variants/lookup?code=XTENANT1' }),
  'GET /inventory?storeId': (r) => ({ method: 'get', path: `/inventory?storeId=${r.storeId}` }),
  'GET /inventory/movements?storeId': (r) => ({ method: 'get', path: `/inventory/movements?storeId=${r.storeId}` }),
  'GET /inventory/receipts?storeId': (r) => ({ method: 'get', path: `/inventory/receipts?storeId=${r.storeId}` }),
  'GET /sessions?storeId': (r) => ({ method: 'get', path: `/sessions?storeId=${r.storeId}` }),
  'GET /sales?storeId': (r) => ({ method: 'get', path: `/sales?storeId=${r.storeId}` }),
  'POST /sales (A session)': (r) => ({ method: 'post', path: '/sales', body: sale(r.sessionId, r.bVariantId), headers: { 'Idempotency-Key': 'xtenant-sale-1' } }),
  'POST /sales (A variant)': (r) => ({ method: 'post', path: '/sales', body: sale(r.bSessionId, r.variantId), headers: { 'Idempotency-Key': 'xtenant-sale-2' } }),
  'POST /sales (A customer)': (r) => ({
    method: 'post',
    path: '/sales',
    body: { ...sale(r.bSessionId, r.bVariantId), customerId: r.customerId },
    headers: { 'Idempotency-Key': 'xtenant-sale-3' },
  }),
};

function sale(sessionId: string, variantId: string) {
  return { sessionId, items: [{ variantId, quantity: '1' }], payments: [{ method: 'CASH', amount: '1' }], expectedTotal: '1' };
}

/** A date range that covers today in any timezone. */
const DAY_BEFORE = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const DAY_AFTER = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

let app: INestApplication;
let a: Org;
let b: Org;
let resources: Resources;

beforeAll(async () => {
  app = await startApp();
  a = await registerOrg();
  b = await registerOrg();
  const register = await http().post('/api/v1/registers').set(bearer(a.token)).send({ storeId: a.storeId, name: 'Till' }).expect(201);
  const user = await createUser(a.token, { roles: [{ roleId: R.CASHIER, storeId: a.storeId }] });
  const role = await http()
    .post('/api/v1/roles')
    .set(bearer(a.token))
    .send({ name: 'Auditor', storeScoped: false, permissions: ['report.view'] })
    .expect(201);
  const post = (path: string, body: object) => http().post(`/api/v1${path}`).set(bearer(a.token)).send(body).expect(201);
  const category = await post('/categories', { name: 'Drinks' });
  const brand = await post('/brands', { name: 'Fizz' });
  const product = await post('/products', {
    name: 'Cola',
    categoryId: category.body.id,
    brandId: brand.body.id,
    variants: [{ sku: 'XTENANT1', price: '1000', barcodes: ['XTENANT2'] }],
  });
  const variant = product.body.variants[0];
  const receipt = await post('/inventory/receipts', { storeId: a.storeId, items: [{ variantId: variant.id, quantity: '5', unitCost: '700' }] });
  const bProduct = (await http().post('/api/v1/products').set(bearer(b.token)).send({ name: 'Own', variants: [{ price: '1' }], trackInventory: false }).expect(201)).body;
  const session = await post(`/registers/${register.body.id}/sessions/open`, { openingCash: '1000' });
  const customer = await post('/customers', { name: 'Ko Aung', phone: '09 7700 11223' });
  const aSale = await http()
    .post('/api/v1/sales')
    .set(bearer(a.token))
    .set('Idempotency-Key', 'xtenant-a-sale')
    .send({ ...sale(session.body.id, variant.id), customerId: customer.body.id, expectedTotal: '1000', payments: [{ method: 'CASH', amount: '1000' }] })
    .expect(201);
  const bRegister = await http().post('/api/v1/registers').set(bearer(b.token)).send({ storeId: b.storeId, name: 'B till' }).expect(201);
  const bSession = await http().post(`/api/v1/registers/${bRegister.body.id}/sessions/open`).set(bearer(b.token)).send({ openingCash: '0' }).expect(201);
  resources = {
    storeId: a.storeId,
    registerId: register.body.id,
    userId: user.id,
    roleId: role.body.id,
    productId: product.body.id,
    variantId: variant.id,
    barcodeId: variant.barcodes[0].id,
    categoryId: category.body.id,
    brandId: brand.body.id,
    receiptId: receipt.body.id,
    sessionId: session.body.id,
    saleId: aSale.body.id,
    customerId: customer.body.id,
    bSessionId: bSession.body.id,
    bProductId: bProduct.id,
    bVariantId: bProduct.variants[0].id,
  };
});
afterAll(() => app.close());

const send = ({ method, path, body, headers }: Call, token: string) => {
  const req = http()[method](`/api/v1${path}`).set(bearer(token)).set(headers ?? {});
  return body ? req.send(body) : req;
};

describe.each(Object.entries({ ...CASES, ...REFERENCE_CASES }))('%s', (_name, build) => {
  it('returns 404 for another organization', async () => {
    const res = await send(build(resources), b.token);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('stock writes with another organization’s store or variant', () => {
  it('return 404 and move nothing', async () => {
    for (const [name, call] of Object.entries(stockWrites(resources, b.storeId))) {
      const res = await send(call, b.token);
      expect([name, res.status, res.body.error?.code]).toEqual([name, 404, 'NOT_FOUND']);
    }
    const stock = await http().get(`/api/v1/inventory?storeId=${a.storeId}`).set(bearer(a.token)).expect(200);
    // 5 received, 1 sold in A's own sale.
    expect(stock.body.data[0]).toMatchObject({ variantId: resources.variantId, quantity: '4', lowStockThreshold: null });
  });
});

describe('lists never include another organization’s records', () => {
  it.each([
    ['/stores', () => resources.storeId],
    ['/registers', () => resources.registerId],
    ['/users', () => resources.userId],
    ['/roles', () => resources.roleId],
    [`/audit-logs`, () => resources.userId],
    ['/products', () => resources.productId],
    ['/categories', () => resources.categoryId],
    ['/brands', () => resources.brandId],
    ['/variants/search?q=Cola', () => resources.variantId],
    ['/inventory/movements', () => resources.variantId],
    ['/inventory/receipts', () => resources.receiptId],
    ['/sessions', () => resources.sessionId],
    ['/sales', () => resources.saleId],
    ['/sales?q=-0', () => resources.saleId],
    ['/customers', () => resources.customerId],
    ['/payments/reference-check?reference=x', () => resources.saleId],
    [`/dashboard?from=${DAY_BEFORE}&to=${DAY_AFTER}`, () => resources.storeId],
    [`/reports/sales?groupBy=store&from=${DAY_BEFORE}&to=${DAY_AFTER}`, () => resources.storeId],
    [`/reports/sales?groupBy=product&from=${DAY_BEFORE}&to=${DAY_AFTER}`, () => resources.variantId],
    ['/reports/inventory', () => resources.variantId],
    [`/reports/sessions?from=${DAY_BEFORE}&to=${DAY_AFTER}`, () => resources.sessionId],
  ])('%s', async (path, idOf) => {
    const res = await http().get(`/api/v1${path}`).set(bearer(b.token)).expect(200);
    expect(JSON.stringify(res.body)).not.toContain(idOf());
  });
});

describe("reports for organization A's store", () => {
  it.each([
    `/dashboard?storeId=STORE&from=${DAY_BEFORE}&to=${DAY_AFTER}`,
    `/reports/sales?storeId=STORE&from=${DAY_BEFORE}&to=${DAY_AFTER}`,
    '/reports/inventory?storeId=STORE',
    `/reports/sessions?storeId=STORE&from=${DAY_BEFORE}&to=${DAY_AFTER}`,
  ])('%s is 404', async (path) => {
    await http().get(`/api/v1${path.replace('STORE', resources.storeId)}`).set(bearer(b.token)).expect(404);
  });
});

describe('organization A is untouched', () => {
  it('still has its original names and active cashier', async () => {
    const store = await http().get(`/api/v1/stores/${a.storeId}`).set(bearer(a.token)).expect(200);
    expect(store.body.name).toBe('Main');
    const user = await http().get(`/api/v1/users/${resources.userId}`).set(bearer(a.token)).expect(200);
    expect(user.body).toMatchObject({ name: 'Staff', status: 'ACTIVE' });
    const product = await http().get(`/api/v1/products/${resources.productId}`).set(bearer(a.token)).expect(200);
    expect(product.body).toMatchObject({ name: 'Cola', categoryName: 'Drinks', brandName: 'Fizz' });
    expect(product.body.variants[0]).toMatchObject({ price: '1000', barcodes: [{ code: 'XTENANT2' }] });
    const customer = await http().get(`/api/v1/customers/${resources.customerId}`).set(bearer(a.token)).expect(200);
    expect(customer.body).toMatchObject({ name: 'Ko Aung', salesCount: 1 });
  });
});

describe('coverage', () => {
  it('every route with an :id parameter has a cross-tenant case', () => {
    const router = app.getHttpAdapter().getInstance().router as {
      stack: { route?: { path: string; methods: Record<string, boolean> } }[];
    };
    const routes = router.stack
      .flatMap((layer) => (layer.route ? Object.keys(layer.route.methods).map((m) => `${m.toUpperCase()} ${layer.route!.path}`) : []))
      .filter((r) => r.includes(':'))
      .map((r) => r.replace('/api/v1', ''));
    expect(routes.length).toBeGreaterThan(0);
    // Payment method settings are keyed by the caller's own organization, not by an id.
    const exempt = ['PATCH /payment-methods/:method'];
    expect(routes.filter((r) => !CASES[r] && !exempt.includes(r))).toEqual([]);
  });
});
