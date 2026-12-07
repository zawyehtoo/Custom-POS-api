import { Injectable } from '@nestjs/common';
import type { Customer, Prisma } from '@prisma/client';
import type { Db } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';

@Injectable()
export class CustomersRepository extends TenantRepository {
  findPage(where: Prisma.CustomerWhereInput, page: { skip: number; take: number }): Promise<[Customer[], number]> {
    return Promise.all([this.db.customer.findMany({ where, orderBy: { name: 'asc' }, ...page }), this.db.customer.count({ where })]);
  }

  /** organizationId is set by the tenant extension. */
  create(tx: Db, data: { name: string; phone: string | null }): Promise<Customer> {
    return tx.customer.create({ data: data as never });
  }
}
