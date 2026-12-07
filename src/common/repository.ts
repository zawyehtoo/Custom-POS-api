import { Inject } from '@nestjs/common';
import { TENANT_PRISMA, type Db, type TenantPrisma } from './prisma';

/**
 * Base for tenant-scoped repositories: every query goes through TenantPrisma, so organizationId is
 * added automatically. Methods take an optional `db` so services can run several repositories'
 * writes (and the audit entry) in one transaction: `repo.transaction((tx) => other.create(tx, …))`.
 */
export abstract class TenantRepository {
  constructor(@Inject(TENANT_PRISMA) protected readonly db: TenantPrisma) {}

  transaction<T>(fn: (tx: Db) => Promise<T>, options?: { timeout?: number }): Promise<T> {
    return this.db.$transaction(fn, options);
  }
}
