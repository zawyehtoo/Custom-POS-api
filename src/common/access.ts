import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { PermissionKey, PermissionMap, RoleKey } from '@zawyehtoo/shared';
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

// ─── Roles (global, seeded; static at runtime) ──────────

export interface RoleInfo {
  id: string;
  key: RoleKey;
  name: string;
  storeScoped: boolean;
  permissions: PermissionKey[];
}

@Injectable()
export class RolesService {
  private cache?: Promise<RoleInfo[]>;

  constructor(private readonly prisma: PrismaService) {}

  all(): Promise<RoleInfo[]> {
    this.cache ??= this.prisma.role
      .findMany({ include: { permissions: true }, orderBy: { name: 'asc' } })
      .then((roles) =>
        roles.map((r) => ({
          id: r.id,
          key: r.key as RoleKey,
          name: r.name,
          storeScoped: r.storeScoped,
          permissions: r.permissions.map((p) => p.permissionKey as PermissionKey),
        })),
      );
    return this.cache;
  }

  async byKey(key: RoleKey): Promise<RoleInfo> {
    const role = (await this.all()).find((r) => r.key === key);
    if (!role) throw new Error(`Role ${key} not seeded`);
    return role;
  }

  async byId(id: string): Promise<RoleInfo> {
    const role = (await this.all()).find((r) => r.id === id);
    if (!role) throw new Error(`Role ${id} not seeded`);
    return role;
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

  constructor(
    private readonly prisma: PrismaService,
    private readonly roles: RolesService,
  ) {}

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

  private async fetch(userId: string, orgId: string): Promise<Access | null> {
    const member = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId: orgId, userId } },
      include: { user: true, organization: true, roles: true },
    });
    if (!member || member.status !== 'ACTIVE' || member.organization.status !== 'ACTIVE') return null;

    const permissions: PermissionMap = {};
    let isOwner = false;
    for (const assignment of member.roles) {
      const role = await this.roles.byId(assignment.roleId);
      if (role.key === 'OWNER') isOwner = true;
      for (const p of role.permissions) {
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
