import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ROLES_GRANTABLE_BY_STORE_MANAGERS, type Paginated, type PermissionKey, type RoleKey } from '@zawyehtoo/shared';
import { AccessService, RolesService } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { auth, can, holdsAnywhere, storeScope } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { pageArgs, paginated } from '../../common/pagination';
import { hashPassword } from '../../common/passwords';
import { AuthService } from '../auth/auth.service';
import { StoresService } from '../stores/stores.service';
import {
  toUserDto,
  type Assigned,
  type Assignment,
  type CreateUserDto,
  type ListUsersQueryDto,
  type Member,
  type RoleAssignmentInput,
  type UpdateUserDto,
  type UserDto,
} from './users.dto';
import { UsersRepository } from './users.repository';

/** Default role key, or null for a custom role (never grantable by Store Managers). */
const grantableByStoreManagers = (key: string | null) =>
  key !== null && ROLES_GRANTABLE_BY_STORE_MANAGERS.includes(key as RoleKey);

@Injectable()
export class UsersService {
  constructor(
    private readonly users: UsersRepository,
    private readonly roles: RolesService,
    private readonly access: AccessService,
    private readonly authService: AuthService,
    private readonly stores: StoresService,
    private readonly audit: AuditService,
  ) {}

  // ─── Reads ────────────────────────────────────────────

  async list(query: ListUsersQueryDto): Promise<Paginated<UserDto>> {
    const scope = storeScope('user.view');
    const search = query.search ?? undefined;
    const contains = { contains: search, mode: 'insensitive' as const };
    const where: Prisma.OrganizationMemberWhereInput = {
      status: query.status,
      AND: [
        query.storeId ? { roles: { some: { storeId: query.storeId } } } : {},
        scope === 'ALL' ? {} : { roles: { some: { storeId: { in: scope } } } },
        search
          ? {
              user: {
                OR: [{ name: contains }, { email: contains }, { phone: contains }, { username: contains }],
              },
            }
          : {},
      ],
    };
    const [rows, total] = await this.users.findPage(where, pageArgs(query));
    return paginated(rows.map(toUserDto), total, query);
  }

  async get(userId: string): Promise<UserDto> {
    return toUserDto(await this.findOr404(userId));
  }

  // ─── Writes ───────────────────────────────────────────

  async create(input: CreateUserDto): Promise<UserDto> {
    const { orgId } = auth();
    const org = await this.users.findOrganizationOrThrow(orgId);
    const assignments = await this.validateAssignments(input.roles);
    const username = input.usernameSuffix ? `${org.slug}.${input.usernameSuffix}` : null;
    await this.assertUnique({ email: input.email, phone: input.phone, username });
    const passwordHash = await hashPassword(input.password);

    const userId = await this.users.transaction(async (tx) => {
      const user = await this.users.create(
        tx,
        orgId,
        { name: input.name, email: input.email ?? null, phone: input.phone ?? null, username, passwordHash, mustChangePassword: true },
        assignments,
      );
      await this.audit.record(tx, {
        action: 'user.created',
        resourceType: 'User',
        resourceId: user.id,
        after: { name: user.name, email: user.email, phone: user.phone, username, roles: input.roles },
      });
      return user.id;
    });
    return this.get(userId);
  }

  async update(userId: string, input: UpdateUserDto): Promise<UserDto> {
    const target = await this.findOr404(userId);
    await this.assertCanManage(target, 'user.update');
    await this.assertUnique({ email: input.email, phone: input.phone }, userId);
    const before = { name: target.user.name, email: target.user.email, phone: target.user.phone };
    await this.users.transaction(async (tx) => {
      const user = await this.users.updateUser(tx, userId, input);
      await this.audit.record(tx, {
        action: 'user.updated',
        resourceType: 'User',
        resourceId: userId,
        before,
        after: { name: user.name, email: user.email, phone: user.phone },
      });
    });
    return this.get(userId);
  }

  async setRoles(userId: string, roles: RoleAssignmentInput[]): Promise<UserDto> {
    const target = await this.findOr404(userId);
    await this.assertCanManage(target, 'user.assign_role');
    const assignments = await this.validateAssignments(roles);
    const owner = await this.roles.byKey('OWNER');
    const wasOwner = target.roles.some((r) => r.roleId === owner.id);
    const staysOwner = assignments.some((a) => a.roleId === owner.id);
    if (wasOwner && !staysOwner) await this.assertNotLastOwner(userId);

    const before = this.describeRoles(target.roles);
    await this.users.transaction(async (tx) => {
      await this.users.replaceRoles(tx, auth().orgId, userId, assignments);
      await this.audit.record(tx, {
        action: 'user.roles_changed',
        resourceType: 'User',
        resourceId: userId,
        before,
        after: roles,
      });
    });
    this.access.invalidate(userId);
    return this.get(userId);
  }

  async setActive(userId: string, active: boolean): Promise<UserDto> {
    if (userId === auth().userId) {
      throw new AppError('VALIDATION_ERROR', 'You can’t change your own account status');
    }
    const target = await this.findOr404(userId);
    await this.assertCanManage(target, 'user.deactivate');
    if (!active && this.isOwner(target)) await this.assertNotLastOwner(userId);

    await this.users.transaction(async (tx) => {
      await this.users.setStatus(tx, auth().orgId, userId, active ? 'ACTIVE' : 'INACTIVE');
      if (!active) await this.users.revokeRefreshTokens(tx, userId);
      await this.audit.record(tx, {
        action: active ? 'user.activated' : 'user.deactivated',
        resourceType: 'User',
        resourceId: userId,
        before: { status: target.status },
        after: { status: active ? 'ACTIVE' : 'INACTIVE' },
      });
    });
    this.access.invalidate(userId);
    return this.get(userId);
  }

  async resetPassword(userId: string, newPassword: string): Promise<void> {
    if (userId === auth().userId) {
      throw new AppError('VALIDATION_ERROR', 'Use “Change password” for your own account');
    }
    const target = await this.findOr404(userId);
    await this.assertCanManage(target, 'user.update');
    const passwordHash = await hashPassword(newPassword);
    await this.users.transaction(async (tx) => {
      await this.users.updateUser(tx, userId, { passwordHash, mustChangePassword: true, failedLoginCount: 0, lockedUntil: null });
      await this.audit.record(tx, {
        action: 'user.password_reset_by_admin',
        resourceType: 'User',
        resourceId: userId,
      });
    });
    await this.authService.revokeAll(userId);
    this.access.invalidate(userId);
  }

  // ─── Rules ────────────────────────────────────────────

  /** 404 for users outside the organization, or outside a store-scoped viewer's stores. */
  private async findOr404(userId: string): Promise<Member> {
    const member = await this.users.findMember(auth().orgId, userId);
    if (!member) throw notFound('User');
    const scope = storeScope('user.view');
    if (scope !== 'ALL' && !member.roles.some((r) => r.storeId && scope.includes(r.storeId))) {
      throw notFound('User');
    }
    return member;
  }

  private isOwner(member: Member): boolean {
    return member.roles.some((r) => r.role.key === 'OWNER');
  }

  /**
   * Org-wide managers (Owner/Admin) can manage anyone except that only Owners can change Owners.
   * Store-scoped managers can only manage Cashiers and Inventory Staff in their own stores (PRD §4.3).
   */
  private async assertCanManage(target: Member, permission: PermissionKey): Promise<void> {
    const scope = storeScope(permission);
    if (scope === 'ALL') {
      if (this.isOwner(target) && !auth().isOwner) {
        throw new AppError('FORBIDDEN', 'Only an Owner can change another Owner');
      }
      // No taking over a user who holds anything the caller lacks org-wide (e.g. a custom role vs an Admin).
      // All assigned roles count, inactive ones too: they can be reactivated.
      const roles = await this.roles.forOrg(auth().orgId);
      const targetRoleIds = new Set(target.roles.map((r) => r.roleId));
      const missing = roles
        .filter((r) => targetRoleIds.has(r.id))
        .flatMap((r) => r.permissions)
        .filter((p) => storeScope(p) !== 'ALL');
      if (missing.length) {
        throw new AppError('FORBIDDEN', 'You can’t manage a user who has permissions you don’t have');
      }
      return;
    }
    const manageable =
      target.roles.length > 0 &&
      target.roles.every((r) => grantableByStoreManagers(r.role.key) && r.storeId && scope.includes(r.storeId));
    if (!manageable) {
      throw new AppError('FORBIDDEN', 'You can only manage cashiers and inventory staff in your stores');
    }
  }

  /** Validates role assignments and blocks privilege escalation (BR-029). */
  private async validateAssignments(input: RoleAssignmentInput[]): Promise<Assignment[]> {
    const result = new Map<string, Assignment>();
    for (const [index, a] of input.entries()) {
      // 404 for unknown ids and other organizations' roles (D10)
      const role = await this.roles.find(a.roleId, auth().orgId);
      if (!role) throw notFound('Role');
      const storeId = a.storeId ?? null;
      const path = `roles.${index}.storeId`;

      if (!role.isActive) {
        throw new AppError('VALIDATION_ERROR', `${role.name} is inactive`, [
          { path: `roles.${index}.roleId`, message: 'This role is inactive' },
        ]);
      }
      if (role.storeScoped && !storeId) {
        throw new AppError('VALIDATION_ERROR', `${role.name} must be assigned to a store`, [
          { path, message: 'Choose a store' },
        ]);
      }
      if (!role.storeScoped && storeId) {
        throw new AppError('VALIDATION_ERROR', `${role.name} applies to all stores`, [
          { path, message: 'Remove the store' },
        ]);
      }
      if (storeId && (await this.stores.findOr404(storeId)).status !== 'ACTIVE') {
        throw new AppError('VALIDATION_ERROR', 'That store is archived', [{ path, message: 'Store is archived' }]);
      }
      if (role.key === 'OWNER' && !auth().isOwner) {
        throw new AppError('ROLE_ESCALATION', 'Only an Owner can grant the Owner role');
      }
      if (
        !holdsAnywhere('user.assign_role') &&
        (!grantableByStoreManagers(role.key) || !can('user.create', storeId))
      ) {
        throw new AppError('ROLE_ESCALATION', 'You can only grant Cashier or Inventory Staff roles in your stores');
      }
      const missing = role.permissions.filter((p) => !can(p, storeId));
      if (missing.length) {
        throw new AppError('ROLE_ESCALATION', `You can’t grant ${role.name}: it includes permissions you don’t have`, {
          missing,
        });
      }
      result.set(`${role.id}:${storeId}`, { roleId: role.id, storeId });
    }
    return [...result.values()];
  }

  private async assertNotLastOwner(userId: string): Promise<void> {
    const owner = await this.roles.byKey('OWNER');
    const others = await this.users.countOtherActiveHolders(owner.id, userId);
    if (!others) {
      throw new AppError('LAST_OWNER', 'The organization must keep at least one active Owner');
    }
  }

  /** Friendly DUPLICATE errors before hitting the unique constraints. */
  private async assertUnique(
    fields: { email?: string | null; phone?: string | null; username?: string | null },
    exceptUserId?: string,
  ): Promise<void> {
    for (const field of ['email', 'phone', 'username'] as const) {
      const value = fields[field];
      if (!value) continue;
      const existing = await this.users.findOtherUser(field, value, exceptUserId);
      if (existing) {
        const path = field === 'username' ? 'usernameSuffix' : field;
        throw new AppError('DUPLICATE', `This ${field} is already used by another account`, { field: path });
      }
    }
  }

  private describeRoles(roles: Assigned[]) {
    return roles.map((r) => ({ roleId: r.roleId, role: r.role.name, storeId: r.storeId }));
  }
}
