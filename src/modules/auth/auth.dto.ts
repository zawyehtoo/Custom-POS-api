import type { Organization, Prisma, User } from '@prisma/client';
import {
  changePasswordSchema,
  loginSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  registerSchema,
  type AuthResponse,
  type Me,
  type PermissionMap,
} from '@zawyehtoo/shared';
import type { z } from 'zod';

export { changePasswordSchema, loginSchema, passwordResetConfirmSchema, passwordResetRequestSchema, registerSchema };
export type RegisterDto = z.output<typeof registerSchema>;
export type LoginDto = z.output<typeof loginSchema>;
export type PasswordResetRequestDto = z.output<typeof passwordResetRequestSchema>;
export type PasswordResetConfirmDto = z.output<typeof passwordResetConfirmSchema>;
export type ChangePasswordDto = z.output<typeof changePasswordSchema>;
export type { AuthResponse, Me };

export interface Session {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpires: Date;
}

export const meStoreSelect = { id: true, code: true, name: true, timezone: true } as const satisfies Prisma.StoreSelect;
export type MeStore = Prisma.StoreGetPayload<{ select: typeof meStoreSelect }>;

export const toMeDto = (user: User, org: Organization, stores: MeStore[], permissions: PermissionMap): Me => ({
  user: {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    username: user.username,
    mustChangePassword: user.mustChangePassword,
  },
  organization: {
    id: org.id,
    name: org.name,
    slug: org.slug,
    currency: org.currency,
    cashRoundingIncrement: org.cashRoundingIncrement,
    allowNegativeStock: org.allowNegativeStock,
  },
  stores,
  permissions,
});

export const toAuthResponse = ({ session, me }: { session: Session; me: Me }): AuthResponse => ({
  accessToken: session.accessToken,
  expiresIn: session.expiresIn,
  me,
});
