import { Injectable } from '@nestjs/common';
import type { Prisma, Store } from '@prisma/client';
import type { Db } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';

@Injectable()
export class StoresRepository extends TenantRepository {
  findById(id: string, db: Db = this.db): Promise<Store | null> {
    return db.store.findUnique({ where: { id } });
  }

  findPage(where: Prisma.StoreWhereInput, page: { skip: number; take: number }): Promise<[Store[], number]> {
    return Promise.all([this.db.store.findMany({ where, orderBy: { code: 'asc' }, ...page }), this.db.store.count({ where })]);
  }

  /** The store and its sale-number sequence. */
  async create(tx: Db, data: Omit<Prisma.StoreUncheckedCreateInput, 'id'>): Promise<Store> {
    const store = await tx.store.create({ data });
    await tx.storeSequence.create({ data: { storeId: store.id, organizationId: store.organizationId } });
    return store;
  }

  update(tx: Db, id: string, data: Prisma.StoreUncheckedUpdateInput): Promise<Store> {
    return tx.store.update({ where: { id }, data });
  }

  countOpenSessions(storeId: string): Promise<number> {
    return this.db.registerSession.count({ where: { storeId, status: 'OPEN' } });
  }
}
