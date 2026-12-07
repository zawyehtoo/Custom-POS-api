import { Injectable } from '@nestjs/common';
import { AuditService } from '../../common/audit.service';
import { assertCan } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import {
  toNamedDto,
  type CreateNamedDto,
  type ListNamedQueryDto,
  type NamedDto,
  type NameKind,
  type UpdateNamedDto,
} from './catalog.dto';
import { NamesRepository } from './names.repository';

const LABEL: Record<NameKind, string> = { category: 'Category', brand: 'Brand' };

/** Categories and brands: flat, organization-wide name lists (PRD §5.3). */
@Injectable()
export class NamesService {
  constructor(
    private readonly names: NamesRepository,
    private readonly audit: AuditService,
  ) {}

  async list(kind: NameKind, q: ListNamedQueryDto): Promise<NamedDto[]> {
    const rows = await this.names.findMany(kind, { status: q.status });
    return rows.map(toNamedDto);
  }

  async create(kind: NameKind, input: CreateNamedDto): Promise<NamedDto> {
    await this.assertNameFree(kind, input.name);
    const row = await this.names.transaction(async (tx) => {
      const created = await this.names.create(tx, kind, input.name);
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

  async update(kind: NameKind, id: string, input: UpdateNamedDto): Promise<NamedDto> {
    const before = await this.names.findById(kind, id);
    if (!before) throw notFound(LABEL[kind]);
    if (input.status && input.status !== before.status) assertCan('product.archive');
    if (input.name && input.name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(kind, input.name);
    const after = await this.names.transaction(async (tx) => {
      const updated = await this.names.update(tx, kind, id, input);
      await this.audit.record(tx, {
        action: `${kind}.updated`,
        resourceType: LABEL[kind],
        resourceId: id,
        before: { name: before.name, status: before.status },
        after: { name: updated.name, status: updated.status },
      });
      return updated;
    });
    return toNamedDto(after);
  }

  private async assertNameFree(kind: NameKind, name: string) {
    const taken = await this.names.findByName(kind, name);
    if (taken) throw new AppError('DUPLICATE', `${LABEL[kind]} ${taken.name} already exists`, { field: 'name' });
  }
}
