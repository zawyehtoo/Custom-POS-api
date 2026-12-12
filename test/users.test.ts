import type { INestApplication } from '@nestjs/common';
import { bearer, createStore, createUser, http, loginStaff, registerOrg, startApp, uniq, R } from './helpers';

let app: INestApplication;
beforeAll(async () => {
  app = await startApp();
});
afterAll(() => app.close());

const users = '/api/v1/users';

describe('creating staff', () => {
  it('prefixes usernames with the business code and forces a password change', async () => {
    const org = await registerOrg();
    const user = await createUser(org.token, {
      usernameSuffix: 'Aye.Aye',
      roles: [{ roleId: R.CASHIER, storeId: org.storeId }],
    });
    expect(user.username).toBe(`${org.slug}.aye.aye`);
    expect(user.mustChangePassword).toBe(true);
    expect(user.roles).toEqual([
      { roleId: R.CASHIER, roleKey: 'CASHIER', roleName: 'Cashier', storeId: org.storeId, storeName: 'Main' },
    ]);
  });

  it('reports duplicates against the field the user typed', async () => {
    const org = await registerOrg();
    await createUser(org.token, { usernameSuffix: 'kyaw', roles: [{ roleId: R.ACCOUNTANT }] });
    const res = await http()
      .post(users)
      .set(bearer(org.token))
      .send({ name: 'Kyaw', usernameSuffix: 'kyaw', password: 'temporary1', roles: [{ roleId: R.ACCOUNTANT }] })
      .expect(409);
    expect(res.body.error).toMatchObject({ code: 'DUPLICATE', details: { field: 'usernameSuffix' } });
  });

  it('checks role scope: store roles need a store, org roles must not have one', async () => {
    const org = await registerOrg();
    const send = (roles: unknown) =>
      http().post(users).set(bearer(org.token)).send({ name: 'X', usernameSuffix: `x${uniq()}`, password: 'temporary1', roles });
    await send([{ roleId: R.CASHIER }]).expect(400);
    await send([{ roleId: R.ADMIN, storeId: org.storeId }]).expect(400);
  });
});

describe('privilege escalation (BR-029)', () => {
  it('only an Owner can grant Owner', async () => {
    const org = await registerOrg();
    const admin = await createUser(org.token, { roles: [{ roleId: R.ADMIN }] });
    const adminToken = await loginStaff(admin.loginId);
    const res = await http()
      .post(users)
      .set(bearer(adminToken))
      .send({ name: 'X', usernameSuffix: `x${uniq()}`, password: 'temporary1', roles: [{ roleId: R.OWNER }] })
      .expect(409);
    expect(res.body.error.code).toBe('ROLE_ESCALATION');
    // …and an Admin can't change an Owner.
    const forbidden = await http()
      .patch(`${users}/${org.ownerId}`)
      .set(bearer(adminToken))
      .send({ name: 'Renamed' })
      .expect(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');
  });

  it('a Store Manager can create cashiers only in their own stores', async () => {
    const org = await registerOrg();
    const otherStore = await createStore(org.token);
    const manager = await createUser(org.token, { roles: [{ roleId: R.STORE_MANAGER, storeId: org.storeId }] });
    const token = await loginStaff(manager.loginId);
    const create = (roles: unknown) =>
      http().post(users).set(bearer(token)).send({ name: 'C', usernameSuffix: `c${uniq()}`, password: 'temporary1', roles });

    await create([{ roleId: R.CASHIER, storeId: org.storeId }]).expect(201);
    expect((await create([{ roleId: R.CASHIER, storeId: otherStore }]).expect(409)).body.error.code).toBe('ROLE_ESCALATION');
    expect((await create([{ roleId: R.STORE_MANAGER, storeId: org.storeId }]).expect(409)).body.error.code).toBe(
      'ROLE_ESCALATION',
    );
    await create([{ roleId: R.ACCOUNTANT }]).expect(409);
  });

  it('a Store Manager only sees and manages staff of their stores', async () => {
    const org = await registerOrg();
    const otherStore = await createStore(org.token);
    const manager = await createUser(org.token, { roles: [{ roleId: R.STORE_MANAGER, storeId: org.storeId }] });
    const own = await createUser(org.token, { roles: [{ roleId: R.CASHIER, storeId: org.storeId }] });
    const other = await createUser(org.token, { roles: [{ roleId: R.CASHIER, storeId: otherStore }] });
    const token = await loginStaff(manager.loginId);

    const list = await http().get(users).set(bearer(token)).expect(200);
    const ids = list.body.data.map((u: { id: string }) => u.id);
    expect(ids).toContain(own.id);
    expect(ids).not.toContain(other.id);
    expect(ids).not.toContain(org.ownerId);

    await http().get(`${users}/${other.id}`).set(bearer(token)).expect(404);
    await http().post(`${users}/${own.id}/deactivate`).set(bearer(token)).expect(200);
    // Managers can't change their own peers (another Store Manager).
    const peer = await createUser(org.token, { roles: [{ roleId: R.STORE_MANAGER, storeId: org.storeId }] });
    await http().post(`${users}/${peer.id}/deactivate`).set(bearer(token)).expect(403);
    // Role changes need user.assign_role, which Store Managers don't have.
    await http()
      .put(`${users}/${own.id}/roles`)
      .set(bearer(token))
      .send({ roles: [{ roleId: R.CASHIER, storeId: org.storeId }] })
      .expect(403);
  });
});

describe('owner protections', () => {
  it('keeps at least one active Owner and blocks self-deactivation', async () => {
    const org = await registerOrg();
    const remove = await http()
      .put(`${users}/${org.ownerId}/roles`)
      .set(bearer(org.token))
      .send({ roles: [{ roleId: R.ADMIN }] })
      .expect(409);
    expect(remove.body.error.code).toBe('LAST_OWNER');
    await http().post(`${users}/${org.ownerId}/deactivate`).set(bearer(org.token)).expect(400);

    // With a second Owner, the first can step down.
    const second = await createUser(org.token, { roles: [{ roleId: R.OWNER }] });
    await http()
      .put(`${users}/${org.ownerId}/roles`)
      .set(bearer(org.token))
      .send({ roles: [{ roleId: R.ADMIN }] })
      .expect(200);
    const secondToken = await loginStaff(second.loginId);
    const last = await http().post(`${users}/${org.ownerId}/deactivate`).set(bearer(secondToken)).expect(200);
    expect(last.body.status).toBe('INACTIVE');
  });

  it('role changes take effect immediately', async () => {
    const org = await registerOrg();
    const staff = await createUser(org.token, { roles: [{ roleId: R.ACCOUNTANT }] });
    const token = await loginStaff(staff.loginId);
    await http().get('/api/v1/audit-logs').set(bearer(token)).expect(200);
    await http()
      .put(`${users}/${staff.id}/roles`)
      .set(bearer(org.token))
      .send({ roles: [{ roleId: R.CASHIER, storeId: org.storeId }] })
      .expect(200);
    await http().get('/api/v1/audit-logs').set(bearer(token)).expect(403);
  });
});

describe('admin password reset', () => {
  it('sets a temporary password the user must change', async () => {
    const org = await registerOrg();
    const staff = await createUser(org.token, { roles: [{ roleId: R.CASHIER, storeId: org.storeId }] });
    await loginStaff(staff.loginId);
    await http()
      .post(`${users}/${staff.id}/reset-password`)
      .set(bearer(org.token))
      .send({ newPassword: 'temporary1' })
      .expect(204);
    // loginStaff logs in with "temporary1" and changes it, so it passing proves the reset.
    await loginStaff(staff.loginId);
  });

  it('refuses a custom role taking over a user with permissions it lacks', async () => {
    const org = await registerOrg();
    const roles = (await http().get('/api/v1/roles').set(bearer(org.token)).expect(200)).body as {
      key: string | null;
      permissions: string[];
    }[];
    const cashierPerms = roles.find((r) => r.key === 'CASHIER')!.permissions;
    const custom = await http()
      .post('/api/v1/roles')
      .set(bearer(org.token))
      .send({ name: 'Helpdesk', storeScoped: false, permissions: [...cashierPerms, 'user.view', 'user.update'] })
      .expect(201);
    const helpdesk = await createUser(org.token, { roles: [{ roleId: custom.body.id }] });
    const token = await loginStaff(helpdesk.loginId);
    const admin = await createUser(org.token, { roles: [{ roleId: R.ADMIN }] });
    const cashier = await createUser(org.token, { roles: [{ roleId: R.CASHIER, storeId: org.storeId }] });
    const reset = (id: string, t: string) =>
      http().post(`${users}/${id}/reset-password`).set(bearer(t)).send({ newPassword: 'temporary1' });

    expect((await reset(admin.id, token).expect(403)).body.error.code).toBe('FORBIDDEN');
    await reset(cashier.id, token).expect(204);

    // An Admin can still reset another Admin.
    const adminToken = await loginStaff(admin.loginId);
    const other = await createUser(org.token, { roles: [{ roleId: R.ADMIN }] });
    await reset(other.id, adminToken).expect(204);
  });
});

describe('roles and audit', () => {
  it('lists the six roles and records user changes', async () => {
    const org = await registerOrg();
    const roles = await http().get('/api/v1/roles').set(bearer(org.token)).expect(200);
    expect(roles.body.map((r: { key: string }) => r.key)).toEqual([
      'OWNER',
      'ADMIN',
      'STORE_MANAGER',
      'CASHIER',
      'INVENTORY_STAFF',
      'ACCOUNTANT',
    ]);
    const staff = await createUser(org.token, { roles: [{ roleId: R.ACCOUNTANT }] });
    const audit = await http()
      .get('/api/v1/audit-logs')
      .query({ resourceId: staff.id })
      .set(bearer(org.token))
      .expect(200);
    expect(audit.body.data[0]).toMatchObject({ action: 'user.created', actor: { id: org.ownerId } });
  });
});
