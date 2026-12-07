import { Injectable } from '@nestjs/common';
import type { Store } from '@prisma/client';
import type { Paginated } from '@zawyehtoo/shared';
import { AuditService } from '../../common/audit.service';
import { assertCan, auth, storeFilter } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { pageArgs, paginated } from '../../common/pagination';
import { toStoreDto, type CreateStoreDto, type ListStoresQueryDto, type StoreDto, type UpdateStoreDto } from './stores.dto';
import { StoresRepository } from './stores.repository';

const AUDITED_FIELDS = ['name', 'address', 'phone', 'receiptHeader', 'receiptFooter', 'status'] as const;
const pick = (s: Store) => Object.fromEntries(AUDITED_FIELDS.map((f) => [f, s[f]]));

@Injectable()
export class StoresService {
  constructor(
    private readonly stores: StoresRepository,
    private readonly audit: AuditService,
  ) {}

  /** 404 before 403, so ids from other organizations never confirm existence. */
  async findOr404(id: string): Promise<Store> {
    const store = await this.stores.findById(id);
    if (!store) throw notFound('Store');
    return store;
  }

  async list(query: ListStoresQueryDto): Promise<Paginated<StoreDto>> {
    const [rows, total] = await this.stores.findPage({ id: storeFilter('store.view'), status: query.status }, pageArgs(query));
    return paginated(rows.map(toStoreDto), total, query);
  }

  async get(id: string): Promise<StoreDto> {
    const store = await this.findOr404(id);
    assertCan('store.view', id);
    return toStoreDto(store);
  }

  async create(input: CreateStoreDto): Promise<StoreDto> {
    assertCan('store.create');
    const store = await this.stores.transaction(async (tx) => {
      const created = await this.stores.create(tx, { ...input, organizationId: auth().orgId });
      await this.audit.record(tx, {
        action: 'store.created',
        resourceType: 'Store',
        resourceId: created.id,
        storeId: created.id,
        after: { code: created.code, ...pick(created) },
      });
      return created;
    });
    return toStoreDto(store);
  }

  async update(id: string, input: UpdateStoreDto): Promise<StoreDto> {
    const before = await this.findOr404(id);
    assertCan('store.update', id);
    if (input.status && input.status !== before.status) {
      assertCan('store.archive', id);
      if (input.status === 'ARCHIVED') {
        const open = await this.stores.countOpenSessions(id);
        if (open) {
          throw new AppError('HAS_OPEN_SESSIONS', `Close the ${open} open register session(s) first`, { open });
        }
      }
    }
    const after = await this.stores.transaction(async (tx) => {
      const updated = await this.stores.update(tx, id, input);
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
    return toStoreDto(after);
  }
}
