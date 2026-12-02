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
import { ROLE_KEYS, type PermissionKey, type RoleKey } from '../permissions';
import { MEMBER_STATUSES, type MemberStatus } from '../enums';

export const roleAssignmentSchema = z.object({
  roleKey: z.enum(ROLE_KEYS),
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
  roles: { roleKey: RoleKey; roleName: string; storeId: string | null; storeName: string | null }[];
  createdAt: string;
}

export interface RoleDto {
  key: RoleKey;
  name: string;
  storeScoped: boolean;
  permissions: PermissionKey[];
}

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
