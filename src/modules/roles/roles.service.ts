import { Inject, Injectable } from '@nestjs/common';
import type { createRoleSchema, PermissionKey, RoleDto, updateRoleSchema } from '@zawyehtoo/shared';
import type { z } from 'zod';
import { AccessService, RolesService as RoleLookup, type RoleInfo } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { auth, storeScope } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { PrismaService, TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';

/** Custom roles (D16). Default roles are read-only. */
@Injectable()
export class RolesAdminService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrisma,
    private readonly prisma: PrismaService,
    private readonly roles: RoleLookup,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<RoleDto[]> {
    const [roles, counts] = await Promise.all([this.roles.forOrg(auth().orgId), this.activeUsers()]);
    return roles.map((r) => this.toDto(r, counts.get(r.id) ?? 0));
  }

  async get(id: string): Promise<RoleDto> {
    const role = await this.findOr404(id);
    return this.toDto(role, (await this.activeUsers(id)).get(id) ?? 0);
  }

  async create(input: z.output<typeof createRoleSchema>): Promise<RoleDto> {
    this.assertHoldsAll(input.permissions);
    await this.assertNameFree(input.name);
    const { orgId } = auth();
    const id = await this.db.$transaction(async (tx) => {
      // Row lock on the organization serializes code numbering.
      const { roleSequence } = await tx.organization.update({
        where: { id: orgId },
        data: { roleSequence: { increment: 1 } },
        select: { roleSequence: true },
      });
      const role = await tx.role.create({
        data: {
          organizationId: orgId,
          code: `RID-${String(roleSequence).padStart(4, '0')}`,
          name: input.name,
          description: input.description ?? null,
          storeScoped: input.storeScoped,
          permissions: { createMany: { data: input.permissions.map((permissionKey) => ({ permissionKey })) } },
        },
      });
      await this.audit.record(tx, {
        action: 'role.created',
        resourceType: 'Role',
        resourceId: role.id,
        after: { code: role.code, name: role.name, storeScoped: role.storeScoped, permissions: input.permissions },
      });
      return role.id;
    });
    return this.get(id);
  }

  async update(id: string, input: z.output<typeof updateRoleSchema>): Promise<RoleDto> {
    const role = await this.findCustomOr404(id);
    const permissions = input.permissions ?? role.permissions;
    this.assertHoldsAll(permissions);
    if (input.name && input.name.toLowerCase() !== role.name.toLowerCase()) await this.assertNameFree(input.name);

    await this.db.$transaction(async (tx) => {
      const updated = await tx.role.update({
        where: { id },
        data: { name: input.name, description: input.description },
      });
      if (input.permissions) {
        await tx.rolePermission.deleteMany({ where: { roleId: id, permissionKey: { notIn: permissions } } });
        await tx.rolePermission.createMany({
          data: permissions.map((permissionKey) => ({ roleId: id, permissionKey })),
          skipDuplicates: true,
        });
      }
      await this.audit.record(tx, {
        action: 'role.updated',
        resourceType: 'Role',
        resourceId: id,
        before: { name: role.name, description: role.description, permissions: role.permissions },
        after: { name: updated.name, description: updated.description, permissions },
      });
    });
    this.access.invalidateAll();
    return this.get(id);
  }

  async setActive(id: string, active: boolean): Promise<RoleDto> {
    const role = await this.findCustomOr404(id);
    this.assertHoldsAll(role.permissions);
    if (!active) {
      // ponytail: check-then-write; a role assigned at the same instant stays assigned but grants
      // nothing (inactive roles are skipped in AccessService), so the race fails closed.
      const holders = (await this.activeUsers(id)).get(id) ?? 0;
      if (holders) {
        throw new AppError(
          'ROLE_IN_USE',
          `${holders} active employee${holders === 1 ? '' : 's'} still ${holders === 1 ? 'has' : 'have'} this role. Change their roles first.`,
          { activeUsers: holders },
        );
      }
    }
    await this.db.$transaction(async (tx) => {
      await tx.role.update({ where: { id }, data: { isActive: active } });
      await this.audit.record(tx, {
        action: active ? 'role.activated' : 'role.deactivated',
        resourceType: 'Role',
        resourceId: id,
        before: { isActive: role.isActive },
        after: { isActive: active },
      });
    });
    this.access.invalidateAll();
    return this.get(id);
  }

  // ─── Rules ────────────────────────────────────────────

  private async findOr404(id: string): Promise<RoleInfo> {
    const role = await this.roles.find(id, auth().orgId);
    if (!role) throw notFound('Role');
    return role;
  }

  private async findCustomOr404(id: string): Promise<RoleInfo> {
    const role = await this.findOr404(id);
    if (!role.organizationId) throw new AppError('FORBIDDEN', 'Default roles can’t be changed. Duplicate it instead.');
    return role;
  }

  /** A role may only contain permissions the editor holds organization-wide (no escalation, PRD §4.4). */
  private assertHoldsAll(permissions: PermissionKey[]): void {
    const missing = permissions.filter((p) => storeScope(p) !== 'ALL');
    if (missing.length) {
      throw new AppError('ROLE_ESCALATION', 'This role includes permissions you don’t have', { missing });
    }
  }

  /** Friendly duplicate check; the role_name_unique index is the real guard. */
  private async assertNameFree(name: string): Promise<void> {
    const taken = await this.prisma.role.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        OR: [{ organizationId: null }, { organizationId: auth().orgId }],
      },
      select: { id: true },
    });
    if (taken) throw new AppError('DUPLICATE', 'A role with this name already exists', { field: 'name' });
  }

  /** Distinct active employees per role (a role held in two stores counts once). */
  private async activeUsers(roleId?: string): Promise<Map<string, number>> {
    const rows = await this.db.userRole.groupBy({
      by: ['roleId', 'userId'],
      where: { roleId, member: { status: 'ACTIVE' } },
    });
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.roleId, (counts.get(r.roleId) ?? 0) + 1);
    return counts;
  }

  private toDto(r: RoleInfo, activeUsers: number): RoleDto {
    return {
      id: r.id,
      key: r.key,
      code: r.code,
      name: r.name,
      description: r.description,
      storeScoped: r.storeScoped,
      isActive: r.isActive,
      isDefault: r.organizationId === null,
      permissions: r.permissions,
      activeUsers,
    };
  }
}
