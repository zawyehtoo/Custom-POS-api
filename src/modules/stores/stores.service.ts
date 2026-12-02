import { Inject, Injectable } from '@nestjs/common';
import type { Store } from '@prisma/client';
import type {
  createStoreSchema,
  listStoresQuery,
  Paginated,
  StoreDto,
  updateStoreSchema,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { assertCan, auth, storeFilter } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { pageArgs, paginated } from '../../common/pagination';
import { TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';

const toDto = (s: Store): StoreDto => ({
  id: s.id,
  code: s.code,
  name: s.name,
  address: s.address,
  phone: s.phone,
  timezone: s.timezone,
  receiptHeader: s.receiptHeader,
  receiptFooter: s.receiptFooter,
  status: s.status,
  createdAt: s.createdAt.toISOString(),
});

const AUDITED_FIELDS = ['name', 'address', 'phone', 'receiptHeader', 'receiptFooter', 'status'] as const;
const pick = (s: Store) => Object.fromEntries(AUDITED_FIELDS.map((f) => [f, s[f]]));

@Injectable()
export class StoresService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrisma,
    private readonly audit: AuditService,
  ) {}

  /** 404 before 403, so ids from other organizations never confirm existence. */
  async findOr404(id: string): Promise<Store> {
    const store = await this.db.store.findUnique({ where: { id } });
    if (!store) throw notFound('Store');
    return store;
  }

  async list(query: z.output<typeof listStoresQuery>): Promise<Paginated<StoreDto>> {
    const where = { id: storeFilter('store.view'), status: query.status };
    const [rows, total] = await Promise.all([
      this.db.store.findMany({ where, orderBy: { code: 'asc' }, ...pageArgs(query) }),
      this.db.store.count({ where }),
    ]);
    return paginated(rows.map(toDto), total, query);
  }

  async get(id: string): Promise<StoreDto> {
    const store = await this.findOr404(id);
    assertCan('store.view', id);
    return toDto(store);
  }

  async create(input: z.output<typeof createStoreSchema>): Promise<StoreDto> {
    assertCan('store.create');
    const store = await this.db.$transaction(async (tx) => {
      const created = await tx.store.create({ data: { ...input, organizationId: auth().orgId } });
      await tx.storeSequence.create({
        data: { storeId: created.id, organizationId: created.organizationId },
      });
      await this.audit.record(tx, {
        action: 'store.created',
        resourceType: 'Store',
        resourceId: created.id,
        storeId: created.id,
        after: { code: created.code, ...pick(created) },
      });
      return created;
    });
    return toDto(store);
  }

  async update(id: string, input: z.output<typeof updateStoreSchema>): Promise<StoreDto> {
    const before = await this.findOr404(id);
    assertCan('store.update', id);
    if (input.status && input.status !== before.status) {
      assertCan('store.archive', id);
      if (input.status === 'ARCHIVED') {
        const open = await this.db.registerSession.count({ where: { storeId: id, status: 'OPEN' } });
        if (open) {
          throw new AppError('HAS_OPEN_SESSIONS', `Close the ${open} open register session(s) first`, { open });
        }
      }
    }
    const after = await this.db.$transaction(async (tx) => {
      const updated = await tx.store.update({ where: { id }, data: input });
      await this.audit.record(tx, {
        action: input.status === 'ARCHIVED' ? 'store.archived' : 'store.updated',
        resourceType: 'Store',
        resourceId: id,
        storeId: id,
        before: pick(before),
        after: pick(updated),
      });
      return updated;
    });
    return toDto(after);
  }
}
