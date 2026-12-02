import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { context } from './context';

/** Anything with auditLog.create: the tenant client, a transaction, or the unscoped client. */
interface AuditWriter {
  auditLog: { create(args: { data: Prisma.AuditLogUncheckedCreateInput }): Promise<unknown> };
}

export interface AuditEntry {
  action: string;
  resourceType: string;
  resourceId?: string | null;
  storeId?: string | null;
  before?: unknown;
  after?: unknown;
  /** Only for flows without an authenticated context (login, signup, password reset). */
  organizationId?: string | null;
  actorId?: string | null;
}

const json = (v: unknown) =>
  v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue);

@Injectable()
export class AuditService {
  /** Call inside the same transaction as the audited change (PRD §5.11). */
  async record(db: AuditWriter, entry: AuditEntry): Promise<void> {
    const ctx = context();
    await db.auditLog.create({
      data: {
        organizationId: entry.organizationId ?? ctx.orgId ?? null,
        actorId: entry.actorId ?? ctx.userId ?? null,
        storeId: entry.storeId ?? null,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId ?? null,
        before: json(entry.before),
        after: json(entry.after),
        ipAddress: ctx.ip ?? null,
      },
    });
  }
}
