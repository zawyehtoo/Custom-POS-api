import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit.service';
import { assertCan, storeFilter } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { StoresService } from '../stores/stores.service';
import {
  toRegisterDto,
  type CreateRegisterDto,
  type ListRegistersQueryDto,
  type RegisterDto,
  type UpdateRegisterDto,
} from './registers.dto';
import { RegistersRepository } from './registers.repository';

@Injectable()
export class RegistersService {
  constructor(
    private readonly registers: RegistersRepository,
    private readonly stores: StoresService,
    private readonly audit: AuditService,
  ) {}

  async list(query: ListRegistersQueryDto): Promise<{ data: RegisterDto[] }> {
    if (query.storeId) {
      await this.stores.findOr404(query.storeId);
      assertCan('store.view', query.storeId);
    }
    const rows = await this.registers.findMany({ storeId: query.storeId ?? storeFilter('store.view') });
    return { data: rows.map(toRegisterDto) };
  }

  async create(input: CreateRegisterDto): Promise<RegisterDto> {
    const store = await this.stores.findOr404(input.storeId);
    assertCan('register.manage', store.id);
    if (store.status !== 'ACTIVE') {
      throw new AppError('VALIDATION_ERROR', 'This store is archived', [{ path: 'storeId', message: 'Store is archived' }]);
    }
    const register = await this.registers.transaction(async (tx) => {
      const created = await this.registers.create(tx, { organizationId: store.organizationId, storeId: store.id, name: input.name });
      await this.audit.record(tx, {
        action: 'register.created',
        resourceType: 'Register',
        resourceId: created.id,
        storeId: store.id,
        after: { name: created.name },
      });
      return created;
    });
    return toRegisterDto(register);
  }

  async update(id: string, input: UpdateRegisterDto): Promise<RegisterDto> {
    const before = await this.registers.findById(id);
    if (!before) throw notFound('Register');
    assertCan('register.manage', before.storeId);
    if (input.status === 'ARCHIVED' && before.status !== 'ARCHIVED') {
      if (await this.registers.countOpenSessions(id)) throw new AppError('HAS_OPEN_SESSIONS', 'Close this register’s open session first');
    }
    const after = await this.registers.transaction(async (tx) => {
      const updated = await this.registers.update(tx, id, input);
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
    return toRegisterDto(after);
  }
}
