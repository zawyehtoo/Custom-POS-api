import type { AuditLog, Prisma } from '@prisma/client';
import { listAuditLogsQuery, type AuditLogDto } from '@zawyehtoo/shared';
import type { z } from 'zod';

export { listAuditLogsQuery };
export type ListAuditLogsQueryDto = z.output<typeof listAuditLogsQuery>;
export type { AuditLogDto };

export const actorSelect = { id: true, name: true } as const satisfies Prisma.UserSelect;
export type Actor = Prisma.UserGetPayload<{ select: typeof actorSelect }>;

export const toAuditLogDto = (r: AuditLog, actor: Actor | null): AuditLogDto => ({
  id: r.id,
  createdAt: r.createdAt.toISOString(),
  action: r.action,
  resourceType: r.resourceType,
  resourceId: r.resourceId,
  storeId: r.storeId,
  actor,
  before: r.before,
  after: r.after,
  ipAddress: r.ipAddress,
});
