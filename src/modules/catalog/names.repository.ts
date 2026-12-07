import { Injectable } from '@nestjs/common';
import type { Category, Prisma } from '@prisma/client';
import type { Db } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';
import { namedInclude, type NameKind, type NamedRow } from './catalog.dto';

/** Categories and brands. Category and Brand have the same shape, so one delegate type serves both. */
@Injectable()
export class NamesRepository extends TenantRepository {
  private model(kind: NameKind, db: Db = this.db) {
    return db[kind] as unknown as Db['category'];
  }

  findMany(kind: NameKind, where: Prisma.CategoryWhereInput): Promise<NamedRow[]> {
    return this.model(kind).findMany({ where, orderBy: { name: 'asc' }, include: namedInclude });
  }

  findById(kind: NameKind, id: string): Promise<Category | null> {
    return this.model(kind).findUnique({ where: { id } });
  }

  /** Case-insensitive match on one name. */
  findByName(kind: NameKind, name: string): Promise<Category | null> {
    return this.model(kind).findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
  }

  /** Case-insensitive match on several names. */
  findByNames(tx: Db, kind: NameKind, names: string[]): Promise<Category[]> {
    return this.model(kind, tx).findMany({ where: { name: { in: names, mode: 'insensitive' } } });
  }

  create(tx: Db, kind: NameKind, name: string): Promise<Category> {
    return this.model(kind, tx).create({ data: { name } as never });
  }

  async createMany(tx: Db, kind: NameKind, data: { id: string; name: string; organizationId: string }[]): Promise<void> {
    await this.model(kind, tx).createMany({ data });
  }

  update(tx: Db, kind: NameKind, id: string, data: Prisma.CategoryUpdateInput): Promise<NamedRow> {
    return this.model(kind, tx).update({ where: { id }, data, include: namedInclude });
  }
}
