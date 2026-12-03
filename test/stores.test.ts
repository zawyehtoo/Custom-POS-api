import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { bearer, createStore, createUser, http, loginStaff, registerOrg, startApp, R } from './helpers';

let app: INestApplication;
const prisma = new PrismaClient();
beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('stores', () => {
  it('creates stores with an immutable, unique code', async () => {
    const org = await registerOrg();
    const res = await http().post('/api/v1/stores').set(bearer(org.token)).send({ code: 'mdy01', name: 'Mandalay' }).expect(201);
    expect(res.body).toMatchObject({ code: 'MDY01', timezone: 'Asia/Yangon', status: 'ACTIVE' });
    const dup = await http().post('/api/v1/stores').set(bearer(org.token)).send({ code: 'MDY01', name: 'Again' }).expect(409);
    expect(dup.body.error).toMatchObject({ code: 'DUPLICATE', details: { field: 'code' } });
    await http().patch(`/api/v1/stores/${res.body.id}`).set(bearer(org.token)).send({ code: 'NEW' }).expect(400);
    expect(await prisma.storeSequence.count({ where: { storeId: res.body.id } })).toBe(1);
  });

  it('limits store-scoped users to their stores', async () => {
    const org = await registerOrg();
    const other = await createStore(org.token);
    const manager = await createUser(org.token, { roles: [{ roleId: R.STORE_MANAGER, storeId: org.storeId }] });
    const token = await loginStaff(manager.loginId);

    const list = await http().get('/api/v1/stores').set(bearer(token)).expect(200);
    expect(list.body.data.map((s: { id: string }) => s.id)).toEqual([org.storeId]);
    await http().patch(`/api/v1/stores/${org.storeId}`).set(bearer(token)).send({ name: 'Renamed' }).expect(200);
    const denied = await http().patch(`/api/v1/stores/${other}`).set(bearer(token)).send({ name: 'No' }).expect(403);
    expect(denied.body.error.code).toBe('STORE_ACCESS_DENIED');
    // Managers can edit but not archive (store.archive is Owner/Admin only).
    await http().patch(`/api/v1/stores/${org.storeId}`).set(bearer(token)).send({ status: 'ARCHIVED' }).expect(403);
    await http().post('/api/v1/stores').set(bearer(token)).send({ code: 'NOPE', name: 'No' }).expect(403);
  });

  it('refuses to archive a store with an open register session', async () => {
    const org = await registerOrg();
    const register = await http()
      .post('/api/v1/registers')
      .set(bearer(org.token))
      .send({ storeId: org.storeId, name: 'Till 1' })
      .expect(201);
    await prisma.registerSession.create({
      data: {
        organizationId: org.orgId,
        storeId: org.storeId,
        registerId: register.body.id,
        openedById: org.ownerId,
        openingCash: 0,
      },
    });
    const res = await http().patch(`/api/v1/stores/${org.storeId}`).set(bearer(org.token)).send({ status: 'ARCHIVED' }).expect(409);
    expect(res.body.error.code).toBe('HAS_OPEN_SESSIONS');
    await http().patch(`/api/v1/registers/${register.body.id}`).set(bearer(org.token)).send({ status: 'ARCHIVED' }).expect(409);
  });
});

describe('registers', () => {
  it('creates, renames and archives registers', async () => {
    const org = await registerOrg();
    const created = await http().post('/api/v1/registers').set(bearer(org.token)).send({ storeId: org.storeId, name: 'Till 1' }).expect(201);
    await http().post('/api/v1/registers').set(bearer(org.token)).send({ storeId: org.storeId, name: 'Till 1' }).expect(409);
    await http().patch(`/api/v1/registers/${created.body.id}`).set(bearer(org.token)).send({ name: 'Front' }).expect(200);
    const archived = await http().patch(`/api/v1/registers/${created.body.id}`).set(bearer(org.token)).send({ status: 'ARCHIVED' }).expect(200);
    expect(archived.body).toMatchObject({ name: 'Front', status: 'ARCHIVED' });
    const list = await http().get('/api/v1/registers').query({ storeId: org.storeId }).set(bearer(org.token)).expect(200);
    expect(list.body.data).toHaveLength(1);
  });

  it('cashiers can list but not manage registers', async () => {
    const org = await registerOrg();
    const cashier = await createUser(org.token, { roles: [{ roleId: R.CASHIER, storeId: org.storeId }] });
    const token = await loginStaff(cashier.loginId);
    await http().get('/api/v1/registers').set(bearer(token)).expect(200);
    await http().post('/api/v1/registers').set(bearer(token)).send({ storeId: org.storeId, name: 'X' }).expect(403);
  });
});

describe('settings and payment methods', () => {
  it('updates POS settings and payment methods, but never disables cash', async () => {
    const org = await registerOrg();
    const settings = await http()
      .patch('/api/v1/settings')
      .set(bearer(org.token))
      .send({ cashRoundingIncrement: 50, allowNegativeStock: true })
      .expect(200);
    expect(settings.body).toMatchObject({ currency: 'MMK', currencyPrecision: 0, cashRoundingIncrement: 50, allowNegativeStock: true });
    await http().patch('/api/v1/settings').set(bearer(org.token)).send({ cashRoundingIncrement: 25 }).expect(400);

    await http().patch('/api/v1/payment-methods/OTHER').set(bearer(org.token)).send({ label: 'CB Pay' }).expect(200);
    await http().patch('/api/v1/payment-methods/MPU').set(bearer(org.token)).send({ enabled: false }).expect(200);
    await http().patch('/api/v1/payment-methods/CASH').set(bearer(org.token)).send({ enabled: false }).expect(400);
    const methods = await http().get('/api/v1/payment-methods').set(bearer(org.token)).expect(200);
    expect(methods.body.find((m: { method: string }) => m.method === 'OTHER').label).toBe('CB Pay');
    expect(methods.body.find((m: { method: string }) => m.method === 'MPU').enabled).toBe(false);

    await http().patch('/api/v1/organizations/me').set(bearer(org.token)).send({ name: 'Renamed Mart' }).expect(200);
  });

  it('cashiers cannot change settings', async () => {
    const org = await registerOrg();
    const cashier = await createUser(org.token, { roles: [{ roleId: R.CASHIER, storeId: org.storeId }] });
    const token = await loginStaff(cashier.loginId);
    await http().patch('/api/v1/settings').set(bearer(token)).send({ allowNegativeStock: true }).expect(403);
    await http().get('/api/v1/payment-methods').set(bearer(token)).expect(200);
  });
});
