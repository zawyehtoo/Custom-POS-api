import type { Prisma } from '@prisma/client';
import { createRegisterSchema, listRegistersQuery, updateRegisterSchema, type RegisterDto } from '@zawyehtoo/shared';
import type { z } from 'zod';

export { createRegisterSchema, listRegistersQuery, updateRegisterSchema };
export type CreateRegisterDto = z.output<typeof createRegisterSchema>;
export type UpdateRegisterDto = z.output<typeof updateRegisterSchema>;
export type ListRegistersQueryDto = z.output<typeof listRegistersQuery>;
export type { RegisterDto };

export const withOpenSession = {
  sessions: { where: { status: 'OPEN' }, select: { id: true, openedAt: true, openedBy: { select: { id: true, name: true } } } },
} as const satisfies Prisma.RegisterInclude;

export type RegisterWithSession = Prisma.RegisterGetPayload<{ include: typeof withOpenSession }>;

export const toRegisterDto = (r: RegisterWithSession): RegisterDto => ({
  id: r.id,
  storeId: r.storeId,
  name: r.name,
  status: r.status,
  createdAt: r.createdAt.toISOString(),
  openSession: r.sessions[0] ? { id: r.sessions[0].id, openedBy: r.sessions[0].openedBy, openedAt: r.sessions[0].openedAt.toISOString() } : null,
});
