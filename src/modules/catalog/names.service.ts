import { Inject, Injectable } from '@nestjs/common';
import type { createNamedSchema, listNamedQuery, NamedDto, updateNamedSchema } from '@zawyehtoo/shared';
import type { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { assertCan } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';

export type NameKind = 'category' | 'brand';
const LABEL: Record<NameKind, string> = { category: 'Category', brand: 'Brand' };

/** Categories and brands: flat, organization-wide name lists (PRD §5.3). */
@Injectable()
export class NamesService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrisma,
    private readonly audit: AuditService,
  ) {}

  // Category and Brand have the same shape, so one delegate type serves both.
  private model(kind: NameKind) {
    return this.db[kind] as unknown as TenantPrisma['category'];
  }

  async list(kind: NameKind, q: z.output<typeof listNamedQuery>): Promise<NamedDto[]> {
    const rows = await this.model(kind).findMany({
      where: { status: q.status },
      orderBy: { name: 'asc' },
      include: { _count: { select: { products: true } } },
    });
    return rows.map((r) => ({ id: r.id, name: r.name, status: r.status, productCount: r._count.products }));
  }

  async create(kind: NameKind, input: z.output<typeof createNamedSchema>): Promise<NamedDto> {
    await this.assertNameFree(kind, input.name);
    const row = await this.db.$transaction(async (tx) => {
      const created = await (tx[kind] as unknown as TenantPrisma['category']).create({ data: { name: input.name } as never });
      await this.audit.record(tx, {
        action: `${kind}.created`,
        resourceType: LABEL[kind],
        resourceId: created.id,
        after: { name: created.name },
      });
      return created;
    });
    return { id: row.id, name: row.name, status: row.status, productCount: 0 };
  }

  async update(kind: NameKind, id: string, input: z.output<typeof updateNamedSchema>): Promise<NamedDto> {
    const before = await this.model(kind).findUnique({ where: { id } });
    if (!before) throw notFound(LABEL[kind]);
    if (input.status && input.status !== before.status) assertCan('product.archive');
    if (input.name && input.name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(kind, input.name);
    const after = await this.db.$transaction(async (tx) => {
      const updated = await (tx[kind] as unknown as TenantPrisma['category']).update({
        where: { id },
        data: input,
        include: { _count: { select: { products: true } } },
      });
      await this.audit.record(tx, {
        action: `${kind}.updated`,
        resourceType: LABEL[kind],
        resourceId: id,
        before: { name: before.name, status: before.status },
        after: { name: updated.name, status: updated.status },
      });
      return updated;
    });
    return { id: after.id, name: after.name, status: after.status, productCount: after._count.products };
  }

  private async assertNameFree(kind: NameKind, name: string) {
    const taken = await this.model(kind).findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
    if (taken) throw new AppError('DUPLICATE', `${LABEL[kind]} ${taken.name} already exists`, { field: 'name' });
  }
}
