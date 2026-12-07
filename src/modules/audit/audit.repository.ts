import { Inject, Injectable } from '@nestjs/common';
import type { AuditLog, Prisma } from '@prisma/client';
import { PrismaService, TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';
import { actorSelect, type Actor } from './audit.dto';

@Injectable()
export class AuditRepository extends TenantRepository {
  constructor(
    @Inject(TENANT_PRISMA) db: TenantPrisma,
    // Users are not tenant-owned; actors are looked up by id on the unscoped client.
    private readonly prisma: PrismaService,
  ) {
    super(db);
  }

  findPage(where: Prisma.AuditLogWhereInput, page: { skip: number; take: number }): Promise<[AuditLog[], number]> {
    return Promise.all([
      this.db.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, ...page }),
      this.db.auditLog.count({ where }),
    ]);
  }

  findActors(ids: string[]): Promise<Actor[]> {
    return this.prisma.user.findMany({ where: { id: { in: ids } }, select: actorSelect });
  }
}
