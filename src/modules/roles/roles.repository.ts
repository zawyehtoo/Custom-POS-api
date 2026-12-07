import { Inject, Injectable } from '@nestjs/common';
import type { Role } from '@prisma/client';
import type { PermissionKey } from '@zawyehtoo/shared';
import { PrismaService, TENANT_PRISMA, type Db, type TenantPrisma } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';

@Injectable()
export class RolesRepository extends TenantRepository {
  constructor(
    @Inject(TENANT_PRISMA) db: TenantPrisma,
    // Role names are checked against the default roles too (organizationId null), which TenantPrisma would hide.
    private readonly prisma: PrismaService,
  ) {
    super(db);
  }

  /** A default role or one of the organization's custom roles with this name (case-insensitive). */
  findByName(name: string, organizationId: string): Promise<{ id: string } | null> {
    return this.prisma.role.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        OR: [{ organizationId: null }, { organizationId }],
      },
      select: { id: true },
    });
  }

  /** Distinct (role, active user) pairs, for one role or all. */
  findActiveHolders(roleId?: string): Promise<{ roleId: string; userId: string }[]> {
    return this.db.userRole.groupBy({
      by: ['roleId', 'userId'],
      where: { roleId, member: { status: 'ACTIVE' } },
    });
  }

  async create(
    tx: Db,
    organizationId: string,
    input: { name: string; description: string | null; storeScoped: boolean; permissions: PermissionKey[] },
  ): Promise<Role> {
    // Row lock on the organization serializes code numbering.
    const { roleSequence } = await tx.organization.update({
      where: { id: organizationId },
      data: { roleSequence: { increment: 1 } },
      select: { roleSequence: true },
    });
    return tx.role.create({
      data: {
        organizationId,
        code: `RID-${String(roleSequence).padStart(4, '0')}`,
        name: input.name,
        description: input.description,
        storeScoped: input.storeScoped,
        permissions: { createMany: { data: input.permissions.map((permissionKey) => ({ permissionKey })) } },
      },
    });
  }

  update(tx: Db, id: string, data: { name?: string; description?: string | null; isActive?: boolean }): Promise<Role> {
    return tx.role.update({ where: { id }, data });
  }

  /** Makes the role's permissions exactly `permissions`. */
  async replacePermissions(tx: Db, roleId: string, permissions: PermissionKey[]): Promise<void> {
    await tx.rolePermission.deleteMany({ where: { roleId, permissionKey: { notIn: permissions } } });
    await tx.rolePermission.createMany({
      data: permissions.map((permissionKey) => ({ roleId, permissionKey })),
      skipDuplicates: true,
    });
  }
}
