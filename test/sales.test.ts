import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { CustomerDetailDto, CustomerDto, Paginated, ProductDto, SaleDto } from '@zawyehtoo/shared';
import { bearer, createStore, createUser, http, loginStaff, registerOrg, startApp, type Org } from './helpers';

// M5: sales history and customers (PRD §5.7, §5.8; Technical Plan Part 2 §7.4).

let app: INestApplication;
beforeAll(async () => {
  app = await startApp();
});
afterAll(() => app.close());

const api = (p: string) => `/api/v1${p}`;
const post = (token: string, p: string, body: object, key?: string) => {
  const req = http().post(api(p)).set(bearer(token));
  return (key ? req.set('Idempotency-Key', key) : req).send(body);
};
const patch = (token: string, p: string, body: object) => http().patch(api(p)).set(bearer(token)).send(body);
const get = (token: string, p: string) => http().get(api(p)).set(bearer(token));
const numbers = (res: { body: Paginated<SaleDto> }) => res.body.data.map((s) => s.number).sort();

/** An untracked item, so sales need no opening stock. */
async function item(org: Org, price = '1000', name = `Item ${randomUUID().slice(0, 6)}`) {
  const p = (await post(org.token, '/products', { name, trackInventory: false, variants: [{ price, cost: '400' }] }).expect(201)).body as ProductDto;
  return { productId: p.id, variantId: p.variants[0].id };
}

/** A user holding a store-scoped custom role in each given store. */
async function staff(org: Org, permissions: string[], storeIds: string[]) {
  const role = await post(org.token, '/roles', { name: `Role ${randomUUID().slice(0, 6)}`, storeScoped: true, permissions }).expect(201);
  const user = await createUser(org.token, { roles: storeIds.map((storeId) => ({ roleId: role.body.id, storeId })) });
  return { token: await loginStaff(user.loginId), userId: user.id };
}
const SELLER = ['pos.access', 'sale.create', 'sale.view', 'register.open', 'register.close', 'product.view', 'store.view', 'customer.view'];

async function openTill(org: Org, token: string, storeId = org.storeId) {
  const registerId = (await post(org.token, '/registers', { storeId, name: `Till ${randomUUID().slice(0, 4)}` }).expect(201)).body.id;
  return (await post(token, `/registers/${registerId}/sessions/open`, { openingCash: '0' }).expect(201)).body.id as string;
}

function sell(token: string, sessionId: string, variantId: string, price: string, payment: object = { method: 'CASH', amount: price }, extra: object = {}) {
  return post(token, '/sales', { sessionId, items: [{ variantId, quantity: '1' }], payments: [payment], expectedTotal: price, ...extra }, randomUUID())
    .expect(201)
    .then((r) => r.body as SaleDto);
}

describe('sales history', () => {
  it('filters by number, payment reference, method, customer, cashier and date', async () => {
    const org = await registerOrg();
    const { variantId } = await item(org, '2000');
    const cashier = await staff(org, SELLER, [org.storeId]);
    const ownerSession = await openTill(org, org.token);
    const cashierSession = await openTill(org, cashier.token);
    const customer = (await post(org.token, '/customers', { name: 'Daw Mya', phone: '09780001111' }).expect(201)).body as CustomerDto;

    const a = await sell(org.token, ownerSession, variantId, '2000');
    const b = await sell(org.token, ownerSession, variantId, '2000', { method: 'KBZPAY', amount: '2000', reference: 'TXN-77881' }, { customerId: customer.id });
    const c = await sell(cashier.token, cashierSession, variantId, '2000');

    const list = (query: string) => get(org.token, `/sales?${query}`).expect(200);
    expect(numbers(await list(''))).toEqual([a.number, b.number, c.number].sort());
    expect(numbers(await list(`q=${b.number.slice(-3)}`))).toEqual([b.number]);
    expect(numbers(await list('q=txn-778'))).toEqual([b.number]); // payment reference, any case
    expect(numbers(await list('method=KBZPAY'))).toEqual([b.number]);
    expect(numbers(await list(`customerId=${customer.id}`))).toEqual([b.number]);
    expect(numbers(await list(`cashierId=${cashier.userId}`))).toEqual([c.number]);
    const after = encodeURIComponent(new Date(Date.now() + 60_000).toISOString());
    const before = encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString());
    expect((await list(`from=${after}`)).body.data).toEqual([]);
    expect(numbers(await list(`from=${before}&to=${after}`))).toHaveLength(3);
    expect((await get(org.token, '/sales?method=BITCOIN').expect(400)).body.error.code).toBe('VALIDATION_ERROR');
  });

  it('shows cashiers only their own sales, and managers every sale in the stores they manage', async () => {
    const org = await registerOrg();
    const storeB = await createStore(org.token);
    const { variantId } = await item(org);
    const sellerA = await staff(org, SELLER, [org.storeId]);
    const sellerB = await staff(org, SELLER, [storeB]);
    // Reports in store A only; just a seller in store B.
    const mixedRole = await post(org.token, '/roles', { name: 'A manager', storeScoped: true, permissions: [...SELLER, 'report.view'] }).expect(201);
    const sellerRole = await post(org.token, '/roles', { name: 'B seller', storeScoped: true, permissions: SELLER }).expect(201);
    const mixedUser = await createUser(org.token, {
      roles: [
        { roleId: mixedRole.body.id, storeId: org.storeId },
        { roleId: sellerRole.body.id, storeId: storeB },
      ],
    });
    const mixed = { token: await loginStaff(mixedUser.loginId), userId: mixedUser.id };

    const inA = await sell(sellerA.token, await openTill(org, sellerA.token), variantId, '1000');
    const inB = await sell(sellerB.token, await openTill(org, sellerB.token, storeB), variantId, '1000');
    const mixedInB = await sell(mixed.token, await openTill(org, mixed.token, storeB), variantId, '1000');

    expect(numbers(await get(sellerA.token, '/sales').expect(200))).toEqual([inA.number]);
    expect(numbers(await get(sellerB.token, '/sales').expect(200))).toEqual([inB.number]);
    expect(numbers(await get(mixed.token, '/sales').expect(200))).toEqual([inA.number, mixedInB.number].sort());
    expect(numbers(await get(org.token, '/sales').expect(200))).toEqual([inA.number, inB.number, mixedInB.number].sort());
    // Asking for someone else's sales doesn't widen what a cashier sees.
    expect((await get(sellerA.token, `/sales?cashierId=${sellerB.userId}`).expect(200)).body.data).toEqual([]);
    await get(mixed.token, `/sales/${inA.id}`).expect(200);
    await get(mixed.token, `/sales/${inB.id}`).expect(404);
    await get(sellerA.token, `/sales?storeId=${storeB}`).expect(403);
  });

  it('keeps product, price and customer snapshots after they are edited', async () => {
    const org = await registerOrg();
    const { productId, variantId } = await item(org, '1500', 'Green tea');
    const customer = (await post(org.token, '/customers', { name: 'U Ba', phone: '09780002222' }).expect(201)).body as CustomerDto;
    const sale = await sell(org.token, await openTill(org, org.token), variantId, '1500', undefined, { customerId: customer.id });

    await patch(org.token, `/products/${productId}`, { name: 'Jasmine tea' }).expect(200);
    await patch(org.token, `/variants/${variantId}`, { price: '1800' }).expect(200);
    await patch(org.token, `/customers/${customer.id}`, { name: 'U Ba Kyaw', phone: '09780003333' }).expect(200);

    const again = (await get(org.token, `/sales/${sale.id}`).expect(200)).body as SaleDto;
    expect(again.items[0]).toMatchObject({ productName: 'Green tea', unitPrice: '1500', lineTotal: '1500' });
    expect(again.customer).toEqual({ id: customer.id, name: 'U Ba', phone: '+959780002222' });
    expect(again.total).toBe('1500');
  });
});

describe('customers', () => {
  it('creates, edits and finds customers with every field', async () => {
    const org = await registerOrg();
    const created = await post(org.token, '/customers', {
      name: 'Ma Hla',
      phone: '09 7800 04444',
      email: 'Hla@Example.com',
      address: 'No. 12, Bogyoke Road',
      note: 'Prefers KBZPay',
    }).expect(201);
    const c = created.body as CustomerDto;
    expect(c).toMatchObject({ phone: '+959780004444', email: 'hla@example.com', address: 'No. 12, Bogyoke Road', note: 'Prefers KBZPay' });

    const edited = await patch(org.token, `/customers/${c.id}`, { email: '', note: 'VIP' }).expect(200);
    expect(edited.body).toMatchObject({ name: 'Ma Hla', phone: '+959780004444', email: null, address: 'No. 12, Bogyoke Road', note: 'VIP' });

    const other = (await post(org.token, '/customers', { name: 'Ko Aung', phone: '09780005555' }).expect(201)).body as CustomerDto;
    const dup = await patch(org.token, `/customers/${other.id}`, { phone: '09780004444' }).expect(409);
    expect(dup.body.error).toMatchObject({ code: 'DUPLICATE', details: { field: 'phone' } });
    await patch(org.token, `/customers/${other.id}`, { phone: '' }).expect(200); // phone is optional
    await patch(org.token, `/customers/${c.id}`, { name: '' }).expect(400);

    expect((await get(org.token, '/customers?search=0978000 4444').expect(200)).body.data.map((x: CustomerDto) => x.id)).toEqual([c.id]);
    const logs = await get(org.token, `/audit-logs?resourceType=Customer`).expect(200);
    expect(logs.body.data.map((l: { action: string }) => l.action)).toEqual(expect.arrayContaining(['customer.created', 'customer.updated']));
  });

  it('shows lifetime spend, sale count, last purchase and purchase history', async () => {
    const org = await registerOrg();
    const { variantId } = await item(org, '2500');
    const customer = (await post(org.token, '/customers', { name: 'Daw Khin' }).expect(201)).body as CustomerDto;
    const fresh = (await get(org.token, `/customers/${customer.id}`).expect(200)).body as CustomerDetailDto;
    expect(fresh).toMatchObject({ lifetimeSpend: '0', salesCount: 0, lastPurchaseAt: null });

    const session = await openTill(org, org.token);
    await sell(org.token, session, variantId, '2500', undefined, { customerId: customer.id });
    const last = await sell(org.token, session, variantId, '2500', undefined, { customerId: customer.id });
    await sell(org.token, session, variantId, '2500'); // walk-in

    const detail = (await get(org.token, `/customers/${customer.id}`).expect(200)).body as CustomerDetailDto;
    expect(detail).toMatchObject({ lifetimeSpend: '5000', salesCount: 2, lastPurchaseAt: last.createdAt });
    const history = (await get(org.token, `/customers/${customer.id}/sales?pageSize=1`).expect(200)).body as Paginated<SaleDto>;
    expect(history).toMatchObject({ total: 2, pageSize: 1 });
    expect(history.data[0].id).toBe(last.id);
  });

  it('needs sale.view for purchase history, and customer.update to edit', async () => {
    const org = await registerOrg();
    const customer = (await post(org.token, '/customers', { name: 'Ko Min' }).expect(201)).body as CustomerDto;
    const viewer = await staff(org, ['customer.view'], [org.storeId]);
    await get(viewer.token, `/customers/${customer.id}`).expect(200);
    expect((await get(viewer.token, `/customers/${customer.id}/sales`).expect(403)).body.error.code).toBe('FORBIDDEN');
    expect((await patch(viewer.token, `/customers/${customer.id}`, { name: 'X' }).expect(403)).body.error.code).toBe('FORBIDDEN');
  });
});
