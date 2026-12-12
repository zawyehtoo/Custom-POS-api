import { Injectable } from '@nestjs/common';
import type { Paginated } from '@zawyehtoo/shared';
import { assertCan } from '../../common/context';
import { pageArgs, paginated } from '../../common/pagination';
import { toAuditLogDto, type AuditLogDto, type ListAuditLogsQueryDto } from './audit.dto';
import { AuditRepository } from './audit.repository';

// Organization-wide audit trail; business dates are Asia/Yangon days.
const dayStart = (d: string) => new Date(`${d}T00:00:00+06:30`);
const dayEnd = (d: string) => new Date(`${d}T23:59:59.999+06:30`);

/** Reads the audit trail. Writing entries is AuditService in src/common. */
@Injectable()
export class AuditLogsService {
  constructor(private readonly logs: AuditRepository) {}

  async list(q: ListAuditLogsQueryDto): Promise<Paginated<AuditLogDto>> {
    assertCan('audit.view'); // entries span every store: organization-wide only
    const where = {
      action: q.action,
      resourceType: q.resourceType,
      resourceId: q.resourceId,
      actorId: q.actorId,
      createdAt: { gte: q.from ? dayStart(q.from) : undefined, lte: q.to ? dayEnd(q.to) : undefined },
    };
    const [rows, total] = await this.logs.findPage(where, pageArgs(q));
    const actorIds = [...new Set(rows.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
    const actors = await this.logs.findActors(actorIds);
    const data = rows.map((r) => toAuditLogDto(r, actors.find((a) => a.id === r.actorId) ?? null));
    return paginated(data, total, q);
  }
}
