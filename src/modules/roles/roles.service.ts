import { Injectable } from '@nestjs/common';
import type { PermissionKey } from '@zawyehtoo/shared';
import { AccessService, RolesService as RoleLookup, type RoleInfo } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { auth, storeScope } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { toRoleDto, type CreateRoleDto, type RoleDto, type UpdateRoleDto } from './roles.dto';
import { RolesRepository } from './roles.repository';

/** Custom roles (D16). Default roles are read-only. */
@Injectable()
export class RolesAdminService {
  constructor(
    private readonly repo: RolesRepository,
    private readonly roles: RoleLookup,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<RoleDto[]> {
    const [roles, counts] = await Promise.all([this.roles.forOrg(auth().orgId), this.activeUsers()]);
    return roles.map((r) => toRoleDto(r, counts.get(r.id) ?? 0));
  }

  async get(id: string): Promise<RoleDto> {
    const role = await this.findOr404(id);
    return toRoleDto(role, (await this.activeUsers(id)).get(id) ?? 0);
  }

  async create(input: CreateRoleDto): Promise<RoleDto> {
    this.assertHoldsAll(input.permissions);
    await this.assertNameFree(input.name);
    const { orgId } = auth();
    const id = await this.repo.transaction(async (tx) => {
      const role = await this.repo.create(tx, orgId, {
        name: input.name,
        description: input.description ?? null,
        storeScoped: input.storeScoped,
        permissions: input.permissions,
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

  async update(id: string, input: UpdateRoleDto): Promise<RoleDto> {
    const role = await this.findCustomOr404(id);
    const permissions = input.permissions ?? role.permissions;
    this.assertHoldsAll(permissions);
    if (input.name && input.name.toLowerCase() !== role.name.toLowerCase()) await this.assertNameFree(input.name);

    await this.repo.transaction(async (tx) => {
      const updated = await this.repo.update(tx, id, { name: input.name, description: input.description });
      if (input.permissions) await this.repo.replacePermissions(tx, id, permissions);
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
    await this.repo.transaction(async (tx) => {
      await this.repo.update(tx, id, { isActive: active });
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
    const taken = await this.repo.findByName(name, auth().orgId);
    if (taken) throw new AppError('DUPLICATE', 'A role with this name already exists', { field: 'name' });
  }

  /** Distinct active employees per role (a role held in two stores counts once). */
  private async activeUsers(roleId?: string): Promise<Map<string, number>> {
    const rows = await this.repo.findActiveHolders(roleId);
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.roleId, (counts.get(r.roleId) ?? 0) + 1);
    return counts;
  }
}
