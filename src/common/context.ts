import { AsyncLocalStorage } from 'node:async_hooks';
import type { PermissionKey, PermissionMap } from '@zawyehtoo/shared';
import { AppError } from './errors';

export interface RequestContext {
  requestId: string;
  ip?: string;
  userId?: string;
  orgId?: string;
  isOwner?: boolean;
  permissions?: PermissionMap;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function context(): RequestContext {
  const ctx = storage.getStore();
  if (!ctx) throw new Error('No request context');
  return ctx;
}

/** The authenticated user and organization. Throws outside an authenticated request. */
export function auth(): Required<Pick<RequestContext, 'userId' | 'orgId' | 'permissions'>> &
  RequestContext {
  const ctx = context();
  if (!ctx.userId || !ctx.orgId || !ctx.permissions) {
    throw new AppError('UNAUTHENTICATED', 'Not signed in');
  }
  return ctx as ReturnType<typeof auth>;
}

/** Stores where the user holds a permission: "ALL" or a list (possibly empty). */
export function storeScope(permission: PermissionKey): 'ALL' | string[] {
  return auth().permissions[permission] ?? [];
}

/** Holds the permission for this store, or organization-wide when storeId is null/undefined. */
export function can(permission: PermissionKey, storeId?: string | null): boolean {
  const scope = storeScope(permission);
  if (scope === 'ALL') return true;
  return storeId ? scope.includes(storeId) : false;
}

export function holdsAnywhere(permission: PermissionKey): boolean {
  const scope = storeScope(permission);
  return scope === 'ALL' || scope.length > 0;
}

export function assertCan(permission: PermissionKey, storeId?: string | null): void {
  if (can(permission, storeId)) return;
  if (storeId && holdsAnywhere(permission)) {
    throw new AppError('STORE_ACCESS_DENIED', 'You do not have access to this store');
  }
  throw new AppError('FORBIDDEN', 'You do not have permission to do this');
}

/** Prisma filter for a store-id column, limited to the stores the user can access. */
export function storeFilter(permission: PermissionKey): { in: string[] } | undefined {
  const scope = storeScope(permission);
  return scope === 'ALL' ? undefined : { in: scope };
}
