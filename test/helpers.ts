import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { AuthResponse, CreateUserInput, RoleKey, UserDto } from '@zawyehtoo/shared';
import { PrismaService } from '../src/common/prisma';
import { createApp } from '../src/app';

let app: INestApplication<App>;

export async function startApp(): Promise<INestApplication<App>> {
  app = (await createApp()) as unknown as INestApplication<App>;
  await app.init();
  const roles = await app.get(PrismaService).role.findMany({ where: { organizationId: null } });
  for (const r of roles) R[r.key as RoleKey] = r.id;
  return app;
}

/** Default role ids by key, filled by startApp(). */
export const R = {} as Record<RoleKey, string>;

export const http = () => request(app.getHttpServer());

let counter = 0;
/** Unique, lowercase suffix so every test creates its own organizations and users. */
export const uniq = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

export const PASSWORD = 'password123';
export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export interface Org {
  token: string;
  orgId: string;
  slug: string;
  storeId: string;
  ownerId: string;
  email: string;
}

export async function registerOrg(): Promise<Org> {
  const slug = `org-${uniq()}`;
  const email = `${slug}@example.test`;
  const res = await http()
    .post('/api/v1/auth/register')
    .send({
      organizationName: `Org ${slug}`,
      organizationSlug: slug,
      ownerName: 'Owner',
      email,
      password: PASSWORD,
      firstStore: { name: 'Main', code: 'MAIN' },
    })
    .expect(201);
  const body = res.body as AuthResponse;
  return {
    token: body.accessToken,
    orgId: body.me.organization.id,
    slug,
    storeId: body.me.stores[0].id,
    ownerId: body.me.user.id,
    email,
  };
}

export async function createStore(token: string, code = `S${uniq().slice(-6).toUpperCase()}`) {
  const res = await http().post('/api/v1/stores').set(bearer(token)).send({ code, name: `Store ${code}` }).expect(201);
  return res.body.id as string;
}

export async function createUser(
  token: string,
  input: Omit<CreateUserInput, 'password' | 'name'> & { name?: string },
): Promise<UserDto & { loginId: string }> {
  const suffix = input.usernameSuffix ?? (input.email || input.phone ? undefined : `u${uniq()}`);
  const res = await http()
    .post('/api/v1/users')
    .set(bearer(token))
    .send({ name: 'Staff', ...input, usernameSuffix: suffix, password: 'temporary1' })
    .expect(201);
  const user = res.body as UserDto;
  return { ...user, loginId: user.username ?? user.email ?? user.phone! };
}

export function login(identifier: string, password = PASSWORD) {
  return http().post('/api/v1/auth/login').send({ identifier, password });
}

/** Logs in with the temporary password, changes it, and returns a usable access token. */
export async function loginStaff(loginId: string): Promise<string> {
  const res = await login(loginId, 'temporary1').expect(200);
  const token = (res.body as AuthResponse).accessToken;
  await http()
    .post('/api/v1/auth/change-password')
    .set(bearer(token))
    .send({ currentPassword: 'temporary1', newPassword: PASSWORD })
    .expect(204);
  return token;
}
