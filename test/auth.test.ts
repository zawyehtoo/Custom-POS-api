import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { MailerService } from '../src/modules/auth/mailer.service';
import { bearer, createUser, http, login, loginStaff, PASSWORD, registerOrg, startApp, uniq, R } from './helpers';

let app: INestApplication;
const prisma = new PrismaClient();

beforeAll(async () => {
  app = await startApp();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const cookieFrom = (res: request.Response) =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('rp_refresh='))!.split(';')[0];

describe('signup', () => {
  it('creates organization, owner, first store and payment methods', async () => {
    const org = await registerOrg();
    const me = await http().get('/api/v1/me').set(bearer(org.token)).expect(200);
    expect(me.body.permissions['settings.update']).toBe('ALL');
    expect(me.body.stores).toHaveLength(1);
    const methods = await http().get('/api/v1/payment-methods').set(bearer(org.token)).expect(200);
    expect(methods.body).toHaveLength(9);
  });

  it('rejects a taken email or business code', async () => {
    const org = await registerOrg();
    const base = {
      organizationName: 'X',
      ownerName: 'X',
      password: PASSWORD,
      firstStore: { name: 'Main', code: 'MAIN' },
    };
    const dupEmail = await http()
      .post('/api/v1/auth/register')
      .send({ ...base, organizationSlug: `x-${uniq()}`, email: org.email.toUpperCase() })
      .expect(409);
    expect(dupEmail.body.error).toMatchObject({ code: 'DUPLICATE', details: { field: 'email' } });
    const dupSlug = await http()
      .post('/api/v1/auth/register')
      .send({ ...base, organizationSlug: org.slug, email: `${uniq()}@example.test` })
      .expect(409);
    expect(dupSlug.body.error.details).toEqual({ field: 'organizationSlug' });
  });

  it('rejects Zawgyi names', async () => {
    const res = await http()
      .post('/api/v1/auth/register')
      .send({
        organizationName: 'ေရႊ ဆိုင္',
        organizationSlug: `z-${uniq()}`,
        ownerName: 'Owner',
        email: `${uniq()}@example.test`,
        password: PASSWORD,
        firstStore: { name: 'Main', code: 'MAIN' },
      })
      .expect(400);
    expect(res.body.error.details[0]).toMatchObject({ path: 'organizationName' });
  });
});

describe('login', () => {
  it('accepts email, username and phone', async () => {
    const org = await registerOrg();
    await login(org.email).expect(200);
    const byUsername = await createUser(org.token, { roles: [{ roleId: R.ACCOUNTANT }] });
    await login(byUsername.username!, 'temporary1').expect(200);
    const phone = `09${String(Date.now()).slice(-9)}`;
    await createUser(org.token, { phone, roles: [{ roleId: R.ACCOUNTANT }] });
    await login(phone, 'temporary1').expect(200);
  });

  it('gives the same error for unknown login and wrong password', async () => {
    const org = await registerOrg();
    const unknown = await login(`nobody-${uniq()}@example.test`).expect(401);
    const wrong = await login(org.email, 'wrong-password').expect(401);
    expect(unknown.body.error).toEqual(wrong.body.error);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('locks an IP after 5 failures, even for the right password, without revealing the lock', async () => {
    const org = await registerOrg();
    let wrong!: request.Response;
    for (let i = 0; i < 5; i++) wrong = await login(org.email, 'wrong-password').expect(401);
    const locked = await login(org.email).expect(401);
    expect(locked.body.error).toEqual(wrong.body.error);
    expect(locked.body.error.code).toBe('INVALID_CREDENTIALS');
    // Another client IP is not locked out (trust proxy 1: X-Forwarded-For is the client IP).
    await login(org.email).set('X-Forwarded-For', '203.0.113.7').expect(200);
  });

  it('locks when wrong guesses arrive in parallel', async () => {
    const org = await registerOrg();
    await Promise.all(Array.from({ length: 8 }, () => login(org.email, 'wrong-password')));
    const locked = await login(org.email).expect(401);
    expect(locked.body.error.code).toBe('INVALID_CREDENTIALS');
  });
});

describe('temporary passwords', () => {
  it('blocks everything except /me and change-password until changed', async () => {
    const org = await registerOrg();
    const cashier = await createUser(org.token, { roles: [{ roleId: R.CASHIER, storeId: org.storeId }] });
    const res = await login(cashier.loginId, 'temporary1').expect(200);
    const token = res.body.accessToken as string;
    expect(res.body.me.user.mustChangePassword).toBe(true);
    const blocked = await http().get('/api/v1/stores').set(bearer(token)).expect(401);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    await http().get('/api/v1/me').set(bearer(token)).expect(200);
    await http()
      .post('/api/v1/auth/change-password')
      .set(bearer(token))
      .send({ currentPassword: 'temporary1', newPassword: PASSWORD })
      .expect(204);
    await http().get('/api/v1/stores').set(bearer(token)).expect(200);
  });
});

describe('refresh tokens', () => {
  it('rotates, tolerates a quick parallel reuse, and revokes everything on later reuse', async () => {
    const org = await registerOrg();
    const first = await login(org.email).expect(200);
    const original = cookieFrom(first);

    const rotated = await http().post('/api/v1/auth/refresh').set('Cookie', original).expect(200);
    const next = cookieFrom(rotated);
    expect(next).not.toBe(original);

    // A second tab presenting the old token straight away is tolerated, once.
    await http().post('/api/v1/auth/refresh').set('Cookie', original).expect(200);
    await http().post('/api/v1/auth/refresh').set('Cookie', original).expect(401);

    // Outside the grace period the same reuse is treated as theft.
    await prisma.refreshToken.updateMany({
      where: { userId: org.ownerId, revokedAt: { not: null } },
      data: { revokedAt: new Date(Date.now() - 60_000) },
    });
    await http().post('/api/v1/auth/refresh').set('Cookie', original).expect(401);
    await http().post('/api/v1/auth/refresh').set('Cookie', next).expect(401);
  });

  it('lets parallel refreshes of one token mint at most two sessions, without revoking the winner', async () => {
    const org = await registerOrg();
    const cookie = cookieFrom(await login(org.email).expect(200));
    const results = await Promise.all([1, 2, 3, 4].map(() => http().post('/api/v1/auth/refresh').set('Cookie', cookie)));
    const ok = results.filter((r) => r.status === 200);
    expect(ok).toHaveLength(2);
    for (const r of ok) await http().post('/api/v1/auth/refresh').set('Cookie', cookieFrom(r)).expect(200);
  });

  it('gives a just-rotated token no grace session after the password changes', async () => {
    const org = await registerOrg();
    const original = cookieFrom(await login(org.email).expect(200));
    const rotated = await http().post('/api/v1/auth/refresh').set('Cookie', original).expect(200);
    await http()
      .post('/api/v1/auth/change-password')
      .set(bearer(rotated.body.accessToken))
      .send({ currentPassword: PASSWORD, newPassword: 'changed-pass-9' })
      .expect(204);
    await http().post('/api/v1/auth/refresh').set('Cookie', original).expect(401);
  });

  it('logout revokes the refresh token', async () => {
    const org = await registerOrg();
    const cookie = cookieFrom(await login(org.email).expect(200));
    await http().post('/api/v1/auth/logout').set('Cookie', cookie).expect(204);
    await http().post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
  });

  it('audits a logout once, and not without a live session', async () => {
    const org = await registerOrg();
    const cookie = cookieFrom(await login(org.email).expect(200));
    await http().post('/api/v1/auth/logout').expect(204);
    await http().post('/api/v1/auth/logout').set('Cookie', cookie).expect(204);
    await http().post('/api/v1/auth/logout').set('Cookie', cookie).expect(204);
    const audit = await http().get('/api/v1/audit-logs').query({ action: 'auth.logout' }).set(bearer(org.token)).expect(200);
    expect(audit.body.data).toHaveLength(1);
    expect(audit.body.data[0]).toMatchObject({ actor: { id: org.ownerId }, resourceId: org.ownerId });
  });
});

describe('deactivation (PRD §5.1)', () => {
  it('takes effect on the next request and blocks login and refresh', async () => {
    const org = await registerOrg();
    const staff = await createUser(org.token, { roles: [{ roleId: R.CASHIER, storeId: org.storeId }] });
    const token = await loginStaff(staff.loginId);
    const cookie = cookieFrom(await login(staff.loginId).expect(200));
    await http().get('/api/v1/stores').set(bearer(token)).expect(200);

    await http().post(`/api/v1/users/${staff.id}/deactivate`).set(bearer(org.token)).expect(200);

    await http().get('/api/v1/stores').set(bearer(token)).expect(401);
    await login(staff.loginId).expect(401);
    await http().post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);

    await http().post(`/api/v1/users/${staff.id}/activate`).set(bearer(org.token)).expect(200);
    await login(staff.loginId).expect(200);
  });
});

describe('password reset', () => {
  it('emails a single-use link that sets a new password', async () => {
    const org = await registerOrg();
    const send = jest.spyOn(app.get(MailerService), 'send').mockResolvedValue();
    await http().post('/api/v1/auth/password-reset/request').send({ email: org.email }).expect(204);
    const token = decodeURIComponent(/token=([^\s]+)/.exec(send.mock.calls[0][2])![1]);

    await http()
      .post('/api/v1/auth/password-reset/confirm')
      .send({ token, newPassword: 'brand-new-pass' })
      .expect(204);
    await login(org.email, 'brand-new-pass').expect(200);
    await http()
      .post('/api/v1/auth/password-reset/confirm')
      .send({ token, newPassword: 'another-pass-1' })
      .expect(400);

    // Unknown emails get the same response and no email.
    send.mockClear();
    await http()
      .post('/api/v1/auth/password-reset/request')
      .send({ email: `nobody-${uniq()}@example.test` })
      .expect(204);
    expect(send).not.toHaveBeenCalled();
  });

  it('uses a link once under parallel use, and voids open links on any password change', async () => {
    const org = await registerOrg();
    const send = jest.spyOn(app.get(MailerService), 'send').mockResolvedValue();
    const requestLink = async () => {
      send.mockClear();
      await http().post('/api/v1/auth/password-reset/request').send({ email: org.email }).expect(204);
      return decodeURIComponent(/token=([^\s]+)/.exec(send.mock.calls[0][2])![1]);
    };
    const confirm = (token: string, newPassword: string) =>
      http().post('/api/v1/auth/password-reset/confirm').send({ token, newPassword });

    const [a, b] = [await requestLink(), await requestLink()];
    const statuses = (await Promise.all([confirm(a, 'parallel-one-1'), confirm(a, 'parallel-two-2')])).map((r) => r.status);
    expect(statuses.sort()).toEqual([204, 400]);
    await confirm(b, 'other-link-pass').expect(400); // voided by the reset

    const c = await requestLink();
    const current = (await login(org.email, 'parallel-one-1')).status === 200 ? 'parallel-one-1' : 'parallel-two-2';
    const owner = await login(org.email, current).expect(200);
    await http()
      .post('/api/v1/auth/change-password')
      .set(bearer(owner.body.accessToken))
      .send({ currentPassword: current, newPassword: 'changed-pass-3' })
      .expect(204);
    await confirm(c, 'too-late-pass').expect(400);
  });

  it('answers the same when the email cannot be sent', async () => {
    const org = await registerOrg();
    jest.spyOn(app.get(MailerService), 'send').mockRejectedValueOnce(new Error('SES down'));
    await http().post('/api/v1/auth/password-reset/request').send({ email: org.email }).expect(204);
  });
});
