import { Injectable } from '@nestjs/common';
import type { Prisma, Register } from '@prisma/client';
import type { Db } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';
import { withOpenSession, type RegisterWithSession } from './registers.dto';

@Injectable()
export class RegistersRepository extends TenantRepository {
  findById(id: string): Promise<Register | null> {
    return this.db.register.findUnique({ where: { id } });
  }

  findMany(where: Prisma.RegisterWhereInput): Promise<RegisterWithSession[]> {
    return this.db.register.findMany({ where, include: withOpenSession, orderBy: [{ storeId: 'asc' }, { name: 'asc' }] });
  }

  create(tx: Db, data: Omit<Prisma.RegisterUncheckedCreateInput, 'id'>): Promise<RegisterWithSession> {
    return tx.register.create({ data, include: withOpenSession });
  }

  update(tx: Db, id: string, data: Prisma.RegisterUncheckedUpdateInput): Promise<RegisterWithSession> {
    return tx.register.update({ where: { id }, data, include: withOpenSession });
  }

  countOpenSessions(registerId: string): Promise<number> {
    return this.db.registerSession.count({ where: { registerId, status: 'OPEN' } });
  }
}
