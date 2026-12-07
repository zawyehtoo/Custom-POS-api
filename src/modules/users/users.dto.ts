import type { Prisma } from '@prisma/client';
import {
  adminResetPasswordSchema,
  createUserSchema,
  listUsersQuery,
  setRolesSchema,
  updateUserSchema,
  type RoleAssignmentInput,
  type RoleKey,
  type UserDto,
} from '@zawyehtoo/shared';
import type { z } from 'zod';

export { adminResetPasswordSchema, createUserSchema, listUsersQuery, setRolesSchema, updateUserSchema };
export type CreateUserDto = z.output<typeof createUserSchema>;
export type UpdateUserDto = z.output<typeof updateUserSchema>;
export type SetRolesDto = z.output<typeof setRolesSchema>;
export type AdminResetPasswordDto = z.output<typeof adminResetPasswordSchema>;
export type ListUsersQueryDto = z.output<typeof listUsersQuery>;
export type { RoleAssignmentInput, UserDto };

export const memberInclude = {
  user: true,
  roles: { include: { store: true, role: true } },
} as const satisfies Prisma.OrganizationMemberInclude;

export type Member = Prisma.OrganizationMemberGetPayload<{ include: typeof memberInclude }>;
export type Assigned = Member['roles'][number];

/** A validated role assignment: storeId null for organization-wide roles. */
export interface Assignment {
  roleId: string;
  storeId: string | null;
}

export const toUserDto = (m: Member): UserDto => ({
  id: m.user.id,
  name: m.user.name,
  email: m.user.email,
  phone: m.user.phone,
  username: m.user.username,
  status: m.status,
  mustChangePassword: m.user.mustChangePassword,
  roles: m.roles.map((r) => ({
    roleId: r.roleId,
    roleKey: r.role.key as RoleKey | null,
    roleName: r.role.name,
    storeId: r.storeId,
    storeName: r.store?.name ?? null,
  })),
  createdAt: m.createdAt.toISOString(),
});
