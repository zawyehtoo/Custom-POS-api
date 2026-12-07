import { Injectable } from '@nestjs/common';
import type { Customer, Prisma } from '@prisma/client';
import type { Db } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';
import type { CustomerStats } from './customers.dto';

@Injectable()
export class CustomersRepository extends TenantRepository {
  findById(id: string): Promise<Customer | null> {
    return this.db.customer.findUnique({ where: { id } });
  }

  findPage(where: Prisma.CustomerWhereInput, page: { skip: number; take: number }): Promise<[Customer[], number]> {
    return Promise.all([this.db.customer.findMany({ where, orderBy: { name: 'asc' }, ...page }), this.db.customer.count({ where })]);
  }

  /** organizationId is set by the tenant extension. */
  create(tx: Db, data: Omit<Prisma.CustomerUncheckedCreateInput, 'id' | 'organizationId'>): Promise<Customer> {
    return tx.customer.create({ data: data as never });
  }

  update(tx: Db, id: string, data: Prisma.CustomerUncheckedUpdateInput): Promise<Customer> {
    return tx.customer.update({ where: { id }, data });
  }

  async stats(customerId: string): Promise<CustomerStats> {
    const agg = await this.db.sale.aggregate({ where: { customerId }, _sum: { total: true }, _count: true, _max: { createdAt: true } });
    return { lifetimeSpend: (agg._sum.total ?? 0).toString(), salesCount: agg._count, lastPurchaseAt: agg._max.createdAt };
  }
}
