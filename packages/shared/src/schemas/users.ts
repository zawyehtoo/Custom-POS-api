import { z } from 'zod';
import {
  blankAsNull,
  blankAsUndefined,
  email,
  id,
  optionalText,
  pagination,
  password,
  phone,
  text,
  usernameSuffix,
} from './common';
import { PERMISSIONS, type PermissionKey, type RoleKey } from '../permissions';
import { MEMBER_STATUSES, type MemberStatus } from '../enums';

export const roleAssignmentSchema = z.object({
  roleId: id,
  storeId: id.nullable().optional(),
});
export type RoleAssignmentInput = z.input<typeof roleAssignmentSchema>;

const roles = z.array(roleAssignmentSchema).min(1, 'Assign at least one role').max(50);

export const createUserSchema = z
  .object({
    name: text(120),
    usernameSuffix: blankAsUndefined(usernameSuffix),
    phone: blankAsUndefined(phone),
    email: blankAsUndefined(email),
    password,
    roles,
  })
  .refine((v) => v.usernameSuffix || v.phone || v.email, {
    message: 'Give a username, phone or email to log in with',
    path: ['usernameSuffix'],
  });
export type CreateUserInput = z.input<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    name: text(120).optional(),
    phone: blankAsNull(phone),
    email: blankAsNull(email),
  })
  .strict();
export type UpdateUserInput = z.input<typeof updateUserSchema>;

export const setRolesSchema = z.object({ roles });
export const adminResetPasswordSchema = z.object({ newPassword: password });

export const listUsersQuery = pagination.extend({
  search: optionalText(100),
  status: z.enum(MEMBER_STATUSES).optional(),
  storeId: id.optional(),
});

export interface UserDto {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  username: string | null;
  status: MemberStatus;
  mustChangePassword: boolean;
  roles: {
    roleId: string;
    /** Default roles only; null for custom roles. */
    roleKey: RoleKey | null;
    roleName: string;
    storeId: string | null;
    storeName: string | null;
  }[];
  createdAt: string;
}

export interface RoleDto {
  id: string;
  /** Default roles only; null for custom roles. */
  key: RoleKey | null;
  /** Custom roles only, e.g. "RID-0003". */
  code: string | null;
  name: string;
  description: string | null;
  storeScoped: boolean;
  isActive: boolean;
  /** true for the six read-only default roles. */
  isDefault: boolean;
  permissions: PermissionKey[];
  /** Active employees holding this role. */
  activeUsers: number;
}

// ─── Custom roles (D16) ─────────────────────────────────

const rolePermissions = z
  .array(z.enum(PERMISSIONS))
  .min(1, 'Choose at least one permission')
  .transform((keys) => [...new Set(keys)]);

export const createRoleSchema = z.object({
  name: text(60),
  description: optionalText(200),
  storeScoped: z.boolean(),
  permissions: rolePermissions,
});
export type CreateRoleInput = z.input<typeof createRoleSchema>;

export const updateRoleSchema = z
  .object({
    name: text(60).optional(),
    description: optionalText(200),
    permissions: rolePermissions.optional(),
  })
  .strict();
export type UpdateRoleInput = z.input<typeof updateRoleSchema>;

// ─── Audit ──────────────────────────────────────────────

export const listAuditLogsQuery = pagination.extend({
  action: z.string().max(100).optional(),
  resourceType: z.string().max(100).optional(),
  resourceId: z.string().max(100).optional(),
  actorId: id.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

export interface AuditLogDto {
  id: string;
  createdAt: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  storeId: string | null;
  actor: { id: string; name: string } | null;
  before: unknown;
  after: unknown;
  ipAddress: string | null;
}
