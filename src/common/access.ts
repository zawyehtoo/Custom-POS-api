import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { Prisma } from '@prisma/client';
import { ROLE_KEYS, type PermissionKey, type PermissionMap, type RoleKey } from '@zawyehtoo/shared';
import { context } from './context';
import { AppError } from './errors';
import { PrismaService } from './prisma';

// ─── Decorators ─────────────────────────────────────────

const PUBLIC = 'public';
const ALLOW_PENDING_PASSWORD = 'allowPendingPassword';
const PERMISSIONS = 'permissions';

/** No access token needed. */
export const Public = () => SetMetadata(PUBLIC, true);
/** Reachable while the user still has to change a temporary password (P9). */
export const AllowPendingPasswordChange = () => SetMetadata(ALLOW_PENDING_PASSWORD, true);
/** The user must hold at least one of these permissions in some scope. Store checks happen in services. */
export const RequirePermission = (...keys: PermissionKey[]) => SetMetadata(PERMISSIONS, keys);

// ─── Roles: six global defaults + each organization's custom roles (D16) ─

export interface RoleInfo {
  id: string;
  key: RoleKey | null;
  code: string | null;
  name: string;
  description: string | null;
  storeScoped: boolean;
  isActive: boolean;
  organizationId: string | null;
  permissions: PermissionKey[];
}

const withPermissions = { permissions: true } as const;

function toRoleInfo(r: Prisma.RoleGetPayload<{ include: typeof withPermissions }>): RoleInfo {
  return {
    id: r.id,
    key: r.key as RoleKey | null,
    code: r.code,
    name: r.name,
    description: r.description,
    storeScoped: r.storeScoped,
    isActive: r.isActive,
    organizationId: r.organizationId,
    permissions: r.permissions.map((p) => p.permissionKey as PermissionKey),
  };
}

/**
 * Role lookups always go through here with an explicit organization filter. Role is not read via
 * TenantPrisma, which would hide the default roles (organizationId null).
 */
@Injectable()
export class RolesService {
  private defaults?: Promise<RoleInfo[]>;

  constructor(private readonly prisma: PrismaService) {}

  /** The six default roles (seeded, static at runtime), in ROLE_KEYS order. */
  defaultRoles(): Promise<RoleInfo[]> {
    this.defaults ??= this.prisma.role
      .findMany({ where: { organizationId: null }, include: withPermissions })
      .then((roles) => ROLE_KEYS.map((key) => toRoleInfo(roles.find((r) => r.key === key)!)));
    return this.defaults;
  }

  async byKey(key: RoleKey): Promise<RoleInfo> {
    const role = (await this.defaultRoles()).find((r) => r.key === key);
    if (!role) throw new Error(`Role ${key} not seeded`);
    return role;
  }

  /** Default roles followed by the organization's custom roles (by code). */
  async forOrg(orgId: string): Promise<RoleInfo[]> {
    const custom = await this.prisma.role.findMany({
      where: { organizationId: orgId },
      include: withPermissions,
      orderBy: { code: 'asc' },
    });
    return [...(await this.defaultRoles()), ...custom.map(toRoleInfo)];
  }

  /** A default role or one of the organization's custom roles; null otherwise. */
  async find(id: string, orgId: string): Promise<RoleInfo | null> {
    const role = await this.prisma.role.findFirst({
      where: { id, OR: [{ organizationId: null }, { organizationId: orgId }] },
      include: withPermissions,
    });
    return role && toRoleInfo(role);
  }
}

// ─── Access (membership + effective permissions) ────────

export interface Access {
  userId: string;
  orgId: string;
  mustChangePassword: boolean;
  isOwner: boolean;
  permissions: PermissionMap;
}

const CACHE_TTL_MS = 30_000;

@Injectable()
export class AccessService {
  // ponytail: per-process cache; with several API instances a change can take up to
  // CACHE_TTL_MS to reach the others. Move to Redis or LISTEN/NOTIFY if that matters.
  private readonly cache = new Map<string, { expires: number; access: Access | null }>();

  constructor(private readonly prisma: PrismaService) {}

  async load(userId: string, orgId: string): Promise<Access | null> {
    const key = `${userId}:${orgId}`;
    const hit = this.cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.access;
    const access = await this.fetch(userId, orgId);
    this.cache.set(key, { expires: Date.now() + CACHE_TTL_MS, access });
    return access;
  }

  /** Call after role, membership or password changes. */
  invalidate(userId: string): void {
    for (const key of this.cache.keys()) if (key.startsWith(`${userId}:`)) this.cache.delete(key);
  }

  /** Call after a role's permissions or status change (affects every holder). */
  invalidateAll(): void {
    this.cache.clear();
  }

  private async fetch(userId: string, orgId: string): Promise<Access | null> {
    const member = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId: orgId, userId } },
      include: { user: true, organization: true, roles: { include: { role: { include: withPermissions } } } },
    });
    if (!member || member.status !== 'ACTIVE' || member.organization.status !== 'ACTIVE') return null;

    const permissions: PermissionMap = {};
    let isOwner = false;
    for (const assignment of member.roles) {
      const role = assignment.role;
      if (!role.isActive) continue; // an inactive role grants nothing
      if (role.key === 'OWNER') isOwner = true;
      for (const { permissionKey } of role.permissions) {
        const p = permissionKey as PermissionKey;
        const current = permissions[p];
        if (current === 'ALL') continue;
        if (!assignment.storeId) permissions[p] = 'ALL';
        else permissions[p] = [...new Set([...(current ?? []), assignment.storeId])];
      }
    }
    return { userId, orgId, mustChangePassword: member.user.mustChangePassword, isOwner, permissions };
  }
}

// ─── Guard ──────────────────────────────────────────────

interface AccessTokenPayload {
  sub: string;
  org: string;
}

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly access: AccessService,
  ) {}

  async canActivate(execution: ExecutionContext): Promise<boolean> {
    const targets = [execution.getHandler(), execution.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;

    const header = execution.switchToHttp().getRequest<Request>().headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) throw new AppError('UNAUTHENTICATED', 'Not signed in');

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
    } catch {
      throw new AppError('UNAUTHENTICATED', 'Session expired. Please sign in again.');
    }

    const access = await this.access.load(payload.sub, payload.org);
    if (!access) throw new AppError('UNAUTHENTICATED', 'Session expired. Please sign in again.');
    if (
      access.mustChangePassword &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_PASSWORD, targets)
    ) {
      throw new AppError('PASSWORD_CHANGE_REQUIRED', 'Please change your temporary password first');
    }

    Object.assign(context(), {
      userId: access.userId,
      orgId: access.orgId,
      isOwner: access.isOwner,
      permissions: access.permissions,
    });

    const required = this.reflector.getAllAndOverride<PermissionKey[]>(PERMISSIONS, targets) ?? [];
    if (required.length && !required.some((p) => access.permissions[p])) {
      throw new AppError('FORBIDDEN', 'You do not have permission to do this');
    }
    return true;
  }
}
