import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import type { ITXClientDenyList } from '@prisma/client/runtime/library';
import { context } from './context';

/**
 * Unscoped client. Only for auth flows (login, signup, refresh), seeding and platform
 * scripts. Everything else injects TenantPrisma (Technical Plan Part 1 §1.4).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit() {
    await this.$connect();
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }
}

/** Models that carry organizationId. */
const TENANT_MODELS = new Set<string>(
  Prisma.dmmf.datamodel.models
    .filter((m) => m.fields.some((f) => f.name === 'organizationId'))
    .map((m) => m.name),
);

const WHERE_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'delete',
  'deleteMany',
  'upsert',
]);

function currentOrgId(): string {
  const orgId = context().orgId;
  if (!orgId) throw new Error('Tenant-scoped query without an organization in context');
  return orgId;
}

function withOrg(data: Record<string, unknown>, orgId: string) {
  if (data.organizationId !== undefined && data.organizationId !== orgId) {
    throw new Error('Refusing to write a record for another organization');
  }
  return { ...data, organizationId: orgId };
}

/**
 * Adds the caller's organizationId to every read, update and delete on tenant-owned models,
 * and sets it on every create. Nested writes are not rewritten; they must set organizationId
 * themselves, and the composite foreign keys reject a wrong one.
 */
export function scopeToTenant(client: PrismaClient) {
  return client.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) return query(args);
          const orgId = currentOrgId();
          const a = args as Record<string, unknown>;
          if (WHERE_OPERATIONS.has(operation)) {
            a.where = { ...(a.where as object), organizationId: orgId };
          }
          if (operation === 'create') a.data = withOrg(a.data as Record<string, unknown>, orgId);
          if (operation === 'upsert') a.create = withOrg(a.create as Record<string, unknown>, orgId);
          if (operation === 'createMany' || operation === 'createManyAndReturn') {
            const data = a.data as Record<string, unknown> | Record<string, unknown>[];
            a.data = Array.isArray(data) ? data.map((d) => withOrg(d, orgId)) : withOrg(data, orgId);
          }
          return query(a as typeof args);
        },
      },
    },
  });
}

export type TenantPrisma = ReturnType<typeof scopeToTenant>;
export const TENANT_PRISMA = Symbol('TENANT_PRISMA');

/** A tenant transaction client, or the tenant client itself: what repository methods accept. */
export type Db = Omit<TenantPrisma, ITXClientDenyList>;
