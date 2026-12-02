import { Controller, Get, Inject, Query } from '@nestjs/common';
import { listAuditLogsQuery, type AuditLogDto, type Paginated } from '@zawyehtoo/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../common/access';
import { pageArgs, paginated } from '../../common/pagination';
import { PrismaService, TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';
import { ZodPipe } from '../../common/zod.pipe';

// Organization-wide audit trail; business dates are Asia/Yangon days.
const dayStart = (d: string) => new Date(`${d}T00:00:00+06:30`);
const dayEnd = (d: string) => new Date(`${d}T23:59:59.999+06:30`);

@Controller('audit-logs')
export class AuditController {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrisma,
    private readonly prisma: PrismaService,
  ) {}

  @RequirePermission('audit.view')
  @Get()
  async list(
    @Query(new ZodPipe(listAuditLogsQuery)) q: z.output<typeof listAuditLogsQuery>,
  ): Promise<Paginated<AuditLogDto>> {
    const where = {
      action: q.action,
      resourceType: q.resourceType,
      resourceId: q.resourceId,
      actorId: q.actorId,
      createdAt: { gte: q.from ? dayStart(q.from) : undefined, lte: q.to ? dayEnd(q.to) : undefined },
    };
    const [rows, total] = await Promise.all([
      this.db.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(q) }),
      this.db.auditLog.count({ where }),
    ]);
    const actorIds = [...new Set(rows.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
    const actors = await this.prisma.user.findMany({
      where: { id: { in: actorIds } },
      select: { id: true, name: true },
    });
    const data = rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      action: r.action,
      resourceType: r.resourceType,
      resourceId: r.resourceId,
      storeId: r.storeId,
      actor: actors.find((a) => a.id === r.actorId) ?? null,
      before: r.before,
      after: r.after,
      ipAddress: r.ipAddress,
    }));
    return paginated(data, total, q);
  }
}
