import { Inject, Injectable } from '@nestjs/common';
import type { Register } from '@prisma/client';
import type {
  createRegisterSchema,
  listRegistersQuery,
  RegisterDto,
  updateRegisterSchema,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { assertCan, storeFilter } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';
import { StoresService } from '../stores/stores.service';

const toDto = (r: Register): RegisterDto => ({
  id: r.id,
  storeId: r.storeId,
  name: r.name,
  status: r.status,
  createdAt: r.createdAt.toISOString(),
});

@Injectable()
export class RegistersService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrisma,
    private readonly stores: StoresService,
    private readonly audit: AuditService,
  ) {}

  async list(query: z.output<typeof listRegistersQuery>): Promise<{ data: RegisterDto[] }> {
    if (query.storeId) {
      await this.stores.findOr404(query.storeId);
      assertCan('store.view', query.storeId);
    }
    const rows = await this.db.register.findMany({
      where: { storeId: query.storeId ?? storeFilter('store.view') },
      orderBy: [{ storeId: 'asc' }, { name: 'asc' }],
    });
    return { data: rows.map(toDto) };
  }

  async create(input: z.output<typeof createRegisterSchema>): Promise<RegisterDto> {
    const store = await this.stores.findOr404(input.storeId);
    assertCan('register.manage', store.id);
    if (store.status !== 'ACTIVE') {
      throw new AppError('VALIDATION_ERROR', 'This store is archived', [
        { path: 'storeId', message: 'Store is archived' },
      ]);
    }
    const register = await this.db.$transaction(async (tx) => {
      const created = await tx.register.create({
        data: { organizationId: store.organizationId, storeId: store.id, name: input.name },
      });
      await this.audit.record(tx, {
        action: 'register.created',
        resourceType: 'Register',
        resourceId: created.id,
        storeId: store.id,
        after: { name: created.name },
      });
      return created;
    });
    return toDto(register);
  }

  async update(id: string, input: z.output<typeof updateRegisterSchema>): Promise<RegisterDto> {
    const before = await this.db.register.findUnique({ where: { id } });
    if (!before) throw notFound('Register');
    assertCan('register.manage', before.storeId);
    if (input.status === 'ARCHIVED' && before.status !== 'ARCHIVED') {
      const open = await this.db.registerSession.count({ where: { registerId: id, status: 'OPEN' } });
      if (open) throw new AppError('HAS_OPEN_SESSIONS', 'Close this register’s open session first');
    }
    const after = await this.db.$transaction(async (tx) => {
      const updated = await tx.register.update({ where: { id }, data: input });
      await this.audit.record(tx, {
        action: input.status === 'ARCHIVED' ? 'register.archived' : 'register.updated',
        resourceType: 'Register',
        resourceId: id,
        storeId: before.storeId,
        before: { name: before.name, status: before.status },
        after: { name: updated.name, status: updated.status },
      });
      return updated;
    });
    return toDto(after);
  }
}
