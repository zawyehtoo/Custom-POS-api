import { Inject, Injectable } from '@nestjs/common';
import type { OrganizationMember, Prisma, Store, User, UserRole } from '@prisma/client';
import {
  ROLE_KEYS,
  ROLES_GRANTABLE_BY_STORE_MANAGERS,
  type createUserSchema,
  type listUsersQuery,
  type Paginated,
  type PermissionKey,
  type RoleAssignmentInput,
  type RoleDto,
  type updateUserSchema,
  type UserDto,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { AccessService, RolesService } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { auth, can, holdsAnywhere, storeScope } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { pageArgs, paginated } from '../../common/pagination';
import { hashPassword } from '../../common/passwords';
import { PrismaService, TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';
import { AuthService } from '../auth/auth.service';
import { StoresService } from '../stores/stores.service';

type Member = OrganizationMember & { user: User; roles: (UserRole & { store: Store | null })[] };
const include = { user: true, roles: { include: { store: true } } } as const;

interface Assignment {
  roleId: string;
  storeId: string | null;
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrisma,
    private readonly prisma: PrismaService,
    private readonly roles: RolesService,
    private readonly access: AccessService,
    private readonly authService: AuthService,
    private readonly stores: StoresService,
    private readonly audit: AuditService,
  ) {}

  // ─── Reads ────────────────────────────────────────────

  async listRoles(): Promise<RoleDto[]> {
    const all = await this.roles.all();
    return ROLE_KEYS.map((key) => all.find((r) => r.key === key)!).map((r) => ({
      key: r.key,
      name: r.name,
      storeScoped: r.storeScoped,
      permissions: r.permissions,
    }));
  }

  async list(query: z.output<typeof listUsersQuery>): Promise<Paginated<UserDto>> {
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
    const [rows, total] = await Promise.all([
      this.db.organizationMember.findMany({
        where,
        include,
        orderBy: { user: { name: 'asc' } },
        ...pageArgs(query),
      }),
      this.db.organizationMember.count({ where }),
    ]);
    return paginated(await Promise.all(rows.map((m) => this.toDto(m))), total, query);
  }

  async get(userId: string): Promise<UserDto> {
    return this.toDto(await this.findOr404(userId));
  }

  // ─── Writes ───────────────────────────────────────────

  async create(input: z.output<typeof createUserSchema>): Promise<UserDto> {
    const { orgId } = auth();
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    const assignments = await this.validateAssignments(input.roles);
    const username = input.usernameSuffix ? `${org.slug}.${input.usernameSuffix}` : null;
    await this.assertUnique({ email: input.email, phone: input.phone, username });
    const passwordHash = await hashPassword(input.password);

    const userId = await this.db.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          name: input.name,
          email: input.email ?? null,
          phone: input.phone ?? null,
          username,
          passwordHash,
          mustChangePassword: true,
        },
      });
      await tx.organizationMember.create({ data: { organizationId: orgId, userId: user.id } });
      await tx.userRole.createMany({
        data: assignments.map((a) => ({ organizationId: orgId, userId: user.id, ...a })),
      });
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

  async update(userId: string, input: z.output<typeof updateUserSchema>): Promise<UserDto> {
    const target = await this.findOr404(userId);
    await this.assertCanManage(target, 'user.update');
    await this.assertUnique({ email: input.email, phone: input.phone }, userId);
    const before = { name: target.user.name, email: target.user.email, phone: target.user.phone };
    await this.db.$transaction(async (tx) => {
      const user = await tx.user.update({ where: { id: userId }, data: input });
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

    const before = await this.describeRoles(target.roles);
    await this.db.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId } });
      await tx.userRole.createMany({
        data: assignments.map((a) => ({ organizationId: auth().orgId, userId, ...a })),
      });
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
    if (!active && (await this.isOwner(target))) await this.assertNotLastOwner(userId);

    await this.db.$transaction(async (tx) => {
      await tx.organizationMember.update({
        where: { organizationId_userId: { organizationId: auth().orgId, userId } },
        data: { status: active ? 'ACTIVE' : 'INACTIVE' },
      });
      if (!active) {
        await tx.refreshToken.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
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
    await this.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash, mustChangePassword: true, failedLoginCount: 0, lockedUntil: null },
      });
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
    const member = await this.db.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId: auth().orgId, userId } },
      include,
    });
    if (!member) throw notFound('User');
    const scope = storeScope('user.view');
    if (scope !== 'ALL' && !member.roles.some((r) => r.storeId && scope.includes(r.storeId))) {
      throw notFound('User');
    }
    return member;
  }

  private async isOwner(member: Member): Promise<boolean> {
    const owner = await this.roles.byKey('OWNER');
    return member.roles.some((r) => r.roleId === owner.id);
  }

  /**
   * Org-wide managers (Owner/Admin) can manage anyone except that only Owners can change Owners.
   * Store-scoped managers can only manage Cashiers and Inventory Staff in their own stores (PRD §4.3).
   */
  private async assertCanManage(target: Member, permission: PermissionKey): Promise<void> {
    const scope = storeScope(permission);
    if (scope === 'ALL') {
      if ((await this.isOwner(target)) && !auth().isOwner) {
        throw new AppError('FORBIDDEN', 'Only an Owner can change another Owner');
      }
      return;
    }
    const roles = await Promise.all(target.roles.map(async (r) => ({ r, role: await this.roles.byId(r.roleId) })));
    const manageable =
      roles.length > 0 &&
      roles.every(
        ({ r, role }) =>
          ROLES_GRANTABLE_BY_STORE_MANAGERS.includes(role.key) && r.storeId && scope.includes(r.storeId),
      );
    if (!manageable) {
      throw new AppError('FORBIDDEN', 'You can only manage cashiers and inventory staff in your stores');
    }
  }

  /** Validates role assignments and blocks privilege escalation (BR-029). */
  private async validateAssignments(input: RoleAssignmentInput[]): Promise<Assignment[]> {
    const result = new Map<string, Assignment>();
    for (const [index, a] of input.entries()) {
      const role = await this.roles.byKey(a.roleKey);
      const storeId = a.storeId ?? null;
      const path = `roles.${index}.storeId`;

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
        (!ROLES_GRANTABLE_BY_STORE_MANAGERS.includes(role.key) || !can('user.create', storeId))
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
    const others = await this.db.userRole.count({
      where: { roleId: owner.id, userId: { not: userId }, member: { status: 'ACTIVE' } },
    });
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
      const existing = await this.prisma.user.findFirst({
        where: { [field]: value, id: { not: exceptUserId } },
        select: { id: true },
      });
      if (existing) {
        const path = field === 'username' ? 'usernameSuffix' : field;
        throw new AppError('DUPLICATE', `This ${field} is already used by another account`, { field: path });
      }
    }
  }

  private describeRoles(roles: (UserRole & { store: Store | null })[]) {
    return Promise.all(
      roles.map(async (r) => ({ roleKey: (await this.roles.byId(r.roleId)).key, storeId: r.storeId })),
    );
  }

  private async toDto(m: Member): Promise<UserDto> {
    return {
      id: m.user.id,
      name: m.user.name,
      email: m.user.email,
      phone: m.user.phone,
      username: m.user.username,
      status: m.status,
      mustChangePassword: m.user.mustChangePassword,
      roles: await Promise.all(
        m.roles.map(async (r) => {
          const role = await this.roles.byId(r.roleId);
          return { roleKey: role.key, roleName: role.name, storeId: r.storeId, storeName: r.store?.name ?? null };
        }),
      ),
      createdAt: m.createdAt.toISOString(),
    };
  }
}
