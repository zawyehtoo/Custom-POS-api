import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../src/common/prisma';
import { bearer, createUser, http, loginStaff, R, registerOrg, startApp, type Org } from './helpers';

let app: INestApplication;
beforeAll(async () => {
  app = await startApp();
});
afterAll(() => app.close());

const roles = '/api/v1/roles';
const createRole = (token: string, body: object) => http().post(roles).set(bearer(token)).send(body);
const me = async (token: string) => (await http().get('/api/v1/me').set(bearer(token)).expect(200)).body;

async function staffWithRole(org: Org, roleId: string, storeId?: string) {
  const user = await createUser(org.token, { roles: [{ roleId, storeId }] });
  return { user, token: await loginStaff(user.loginId) };
}

describe('custom roles', () => {
  it('numbers roles per business and lists them after the defaults', async () => {
    const org = await registerOrg();
    const first = await createRole(org.token, { name: 'Supervisor', storeScoped: true, permissions: ['sale.view'] }).expect(201);
    const second = await createRole(org.token, { name: 'Auditor', description: 'Reads reports', storeScoped: false, permissions: ['report.view', 'report.view'] }).expect(201);
    expect(first.body).toMatchObject({ code: 'RID-0001', key: null, isDefault: false, isActive: true, activeUsers: 0 });
    expect(second.body).toMatchObject({ code: 'RID-0002', description: 'Reads reports', permissions: ['report.view'] });

    const list = (await http().get(roles).set(bearer(org.token)).expect(200)).body;
    expect(list.map((r: { code: string | null; key: string | null }) => r.code ?? r.key)).toEqual([
      'OWNER', 'ADMIN', 'STORE_MANAGER', 'CASHIER', 'INVENTORY_STAFF', 'ACCOUNTANT', 'RID-0001', 'RID-0002',
    ]);
    // Another business starts at RID-0001 and doesn't see these roles.
    const other = await registerOrg();
    expect((await createRole(other.token, { name: 'Supervisor', storeScoped: true, permissions: ['sale.view'] }).expect(201)).body.code).toBe('RID-0001');
  });

  it('rejects duplicate names, including default role names, ignoring case', async () => {
    const org = await registerOrg();
    await createRole(org.token, { name: 'Supervisor', storeScoped: true, permissions: ['sale.view'] }).expect(201);
    for (const name of ['supervisor', 'CASHIER']) {
      const res = await createRole(org.token, { name, storeScoped: true, permissions: ['sale.view'] }).expect(409);
      expect(res.body.error).toMatchObject({ code: 'DUPLICATE', details: { field: 'name' } });
    }
  });

  it('keeps default roles read-only', async () => {
    const org = await registerOrg();
    await http().patch(`${roles}/${R.CASHIER}`).set(bearer(org.token)).send({ name: 'Till' }).expect(403);
    await http().post(`${roles}/${R.CASHIER}/deactivate`).set(bearer(org.token)).expect(403);
  });

  it('grants exactly its permissions, and edits apply on the next request', async () => {
    const org = await registerOrg();
    const role = (await createRole(org.token, { name: 'Stock checker', storeScoped: true, permissions: ['product.view', 'inventory.view'] }).expect(201)).body;
    const { user, token } = await staffWithRole(org, role.id, org.storeId);
    expect(user.roles).toEqual([{ roleId: role.id, roleKey: null, roleName: 'Stock checker', storeId: org.storeId, storeName: 'Main' }]);
    expect((await me(token)).permissions).toEqual({ 'product.view': [org.storeId], 'inventory.view': [org.storeId] });

    await http().patch(`${roles}/${role.id}`).set(bearer(org.token)).send({ permissions: ['product.view'] }).expect(200);
    expect((await me(token)).permissions).toEqual({ 'product.view': [org.storeId] });
  });

  it('store-scoped grants of organization-level permissions do not reach org-wide data', async () => {
    const org = await registerOrg();
    const role = (await createRole(org.token, { name: 'Store auditor', storeScoped: true, permissions: ['audit.view', 'settings.update'] }).expect(201)).body;
    const { token } = await staffWithRole(org, role.id, org.storeId);
    expect((await http().get('/api/v1/audit-logs').set(bearer(token)).expect(403)).body.error.code).toBe('FORBIDDEN');
    await http().patch('/api/v1/settings').set(bearer(token)).send({ allowNegativeStock: true }).expect(403);
    await http().get('/api/v1/settings').set(bearer(token)).expect(403);

    const admin = await staffWithRole(org, R.ADMIN);
    await http().get('/api/v1/audit-logs').set(bearer(admin.token)).expect(200);
  });

  it('blocks deactivation while active employees hold it; inactive roles cannot be assigned', async () => {
    const org = await registerOrg();
    const role = (await createRole(org.token, { name: 'Helper', storeScoped: false, permissions: ['dashboard.view'] }).expect(201)).body;
    const { user } = await staffWithRole(org, role.id);

    const blocked = await http().post(`${roles}/${role.id}/deactivate`).set(bearer(org.token)).expect(409);
    expect(blocked.body.error).toMatchObject({ code: 'ROLE_IN_USE', details: { activeUsers: 1 } });

    await http().put(`/api/v1/users/${user.id}/roles`).set(bearer(org.token)).send({ roles: [{ roleId: R.ACCOUNTANT }] }).expect(200);
    const off = await http().post(`${roles}/${role.id}/deactivate`).set(bearer(org.token)).expect(200);
    expect(off.body).toMatchObject({ isActive: false, activeUsers: 0 });

    await http().put(`/api/v1/users/${user.id}/roles`).set(bearer(org.token)).send({ roles: [{ roleId: role.id }] }).expect(400);
    await http().post(`${roles}/${role.id}/activate`).set(bearer(org.token)).expect(200);
    await http().put(`/api/v1/users/${user.id}/roles`).set(bearer(org.token)).send({ roles: [{ roleId: role.id }] }).expect(200);
  });

  it('only lets editors put in permissions they hold organization-wide', async () => {
    const org = await registerOrg();
    const roleAdmin = (await createRole(org.token, { name: 'Role admin', storeScoped: false, permissions: ['role.manage', 'user.view'] }).expect(201)).body;
    const { token } = await staffWithRole(org, roleAdmin.id);
    await createRole(token, { name: 'Viewer', storeScoped: false, permissions: ['user.view'] }).expect(201);
    const res = await createRole(token, { name: 'Seller', storeScoped: true, permissions: ['sale.create'] }).expect(409);
    expect(res.body.error).toMatchObject({ code: 'ROLE_ESCALATION', details: { missing: ['sale.create'] } });
    // ...and can't edit their own role to gain more.
    await http().patch(`${roles}/${roleAdmin.id}`).set(bearer(token)).send({ permissions: ['role.manage', 'user.view', 'user.create'] }).expect(409);

    // A store-scoped role.manage is not enough to create roles at all.
    const storeRoleAdmin = (await createRole(org.token, { name: 'Store role admin', storeScoped: true, permissions: ['role.manage', 'user.view'] }).expect(201)).body;
    const store = await staffWithRole(org, storeRoleAdmin.id, org.storeId);
    await createRole(store.token, { name: 'Viewer 2', storeScoped: false, permissions: ['user.view'] }).expect(409);
  });

  it('cannot be granted by Store Managers', async () => {
    const org = await registerOrg();
    const role = (await createRole(org.token, { name: 'Till helper', storeScoped: true, permissions: ['sale.view'] }).expect(201)).body;
    const { token } = await staffWithRole(org, R.STORE_MANAGER, org.storeId);
    const res = await http()
      .post('/api/v1/users')
      .set(bearer(token))
      .send({ name: 'X', usernameSuffix: `x${Date.now()}`, password: 'temporary1', roles: [{ roleId: role.id, storeId: org.storeId }] })
      .expect(409);
    expect(res.body.error.code).toBe('ROLE_ESCALATION');
  });

  it('audits changes', async () => {
    const org = await registerOrg();
    const role = (await createRole(org.token, { name: 'Audited', storeScoped: false, permissions: ['report.view'] }).expect(201)).body;
    await http().patch(`${roles}/${role.id}`).set(bearer(org.token)).send({ name: 'Audited 2' }).expect(200);
    const audit = await http().get('/api/v1/audit-logs').query({ resourceId: role.id }).set(bearer(org.token)).expect(200);
    expect(audit.body.data.map((e: { action: string }) => e.action).sort()).toEqual(['role.created', 'role.updated']);
  });
});

describe('database guard', () => {
  it('rejects assigning another organization’s custom role even without the API checks', async () => {
    const a = await registerOrg();
    const b = await registerOrg();
    const role = (await createRole(a.token, { name: 'Private', storeScoped: false, permissions: ['report.view'] }).expect(201)).body;
    const prisma = app.get(PrismaService);
    await expect(
      prisma.userRole.create({ data: { organizationId: b.orgId, userId: b.ownerId, roleId: role.id } }),
    ).rejects.toThrow(/Foreign key constraint/);
  });
});
