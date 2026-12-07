import { createRoleSchema, updateRoleSchema, type RoleDto } from '@zawyehtoo/shared';
import type { z } from 'zod';
import type { RoleInfo } from '../../common/access';

export { createRoleSchema, updateRoleSchema };
export type CreateRoleDto = z.output<typeof createRoleSchema>;
export type UpdateRoleDto = z.output<typeof updateRoleSchema>;
export type { RoleDto };

export const toRoleDto = (r: RoleInfo, activeUsers: number): RoleDto => ({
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
});
