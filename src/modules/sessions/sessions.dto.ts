import { Prisma } from '@prisma/client';
import {
  cashMovementSchema,
  closeSessionSchema,
  forceCloseSessionSchema,
  openSessionSchema,
  sessionsQuery,
  type CashMovementDto,
  type ClosedSessionDto,
  type SessionDto,
  type SessionRowDto,
  type SessionSummary,
} from '@zawyehtoo/shared';
import type { z } from 'zod';

export { cashMovementSchema, closeSessionSchema, forceCloseSessionSchema, openSessionSchema, sessionsQuery };
export type OpenSessionDto = z.output<typeof openSessionSchema>;
export type CashMovementInputDto = z.output<typeof cashMovementSchema>;
export type CloseSessionDto = z.output<typeof closeSessionSchema>;
export type ForceCloseSessionDto = z.output<typeof forceCloseSessionSchema>;
export type SessionsQueryDto = z.output<typeof sessionsQuery>;
export type { CashMovementDto, ClosedSessionDto, SessionDto, SessionRowDto, SessionSummary };

export const person = { select: { id: true, name: true } } as const;
export const sessionInclude = {
  register: { select: { id: true, name: true, store: { select: { id: true, code: true, name: true } } } },
  openedBy: person,
  closedBy: person,
} as const satisfies Prisma.RegisterSessionInclude;
export const closedSessionInclude = {
  ...sessionInclude,
  cashMovements: { include: { createdBy: person }, orderBy: { createdAt: 'asc' } },
} as const satisfies Prisma.RegisterSessionInclude;

export type SessionRow = Prisma.RegisterSessionGetPayload<{ include: typeof sessionInclude }>;
export type ClosedSessionRow = Prisma.RegisterSessionGetPayload<{ include: typeof closedSessionInclude }>;
export type CashMovementRow = Prisma.CashMovementGetPayload<{ include: { createdBy: typeof person } }>;

export const money = (d: Prisma.Decimal | null | undefined) => (d ?? new Prisma.Decimal(0)).toString();

export const toSessionDto = (s: SessionRow): SessionDto => ({
  id: s.id,
  status: s.status,
  store: s.register.store,
  register: { id: s.register.id, name: s.register.name },
  openedBy: s.openedBy,
  openedAt: s.openedAt.toISOString(),
  openingCash: s.openingCash.toString(),
});

export const toSessionRowDto = (s: SessionRow): SessionRowDto => ({
  ...toSessionDto(s),
  closedAt: s.closedAt?.toISOString() ?? null,
  closedBy: s.closedBy,
  forceClosed: s.forceClosed,
  expectedCash: s.expectedCash?.toString() ?? null,
  countedCash: s.countedCash?.toString() ?? null,
  difference: s.difference?.toString() ?? null,
});

export const toCashMovementDto = (m: CashMovementRow): CashMovementDto => ({
  id: m.id,
  type: m.type,
  amount: m.amount.toString(),
  reason: m.reason,
  createdAt: m.createdAt.toISOString(),
  createdBy: m.createdBy,
});
