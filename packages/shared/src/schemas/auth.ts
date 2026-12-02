import { z } from 'zod';
import { email, password, slug, storeCode, text } from './common';
import type { PermissionMap } from '../permissions';

export const registerSchema = z.object({
  organizationName: text(120),
  organizationSlug: slug,
  ownerName: text(120),
  email,
  password,
  firstStore: z.object({ name: text(120), code: storeCode }),
});
export type RegisterInput = z.input<typeof registerSchema>;

export const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Required').max(254),
  password: z.string().min(1, 'Required').max(128),
});
export type LoginInput = z.input<typeof loginSchema>;

export const passwordResetRequestSchema = z.object({ email });
export const passwordResetConfirmSchema = z.object({
  token: z.string().min(20).max(200),
  newPassword: password,
});
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Required').max(128),
  newPassword: password,
});
export type ChangePasswordInput = z.input<typeof changePasswordSchema>;

export interface Me {
  user: {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    username: string | null;
    mustChangePassword: boolean;
  };
  organization: {
    id: string;
    name: string;
    slug: string;
    currency: string;
    cashRoundingIncrement: number;
    allowNegativeStock: boolean;
  };
  stores: { id: string; code: string; name: string; timezone: string }[];
  permissions: PermissionMap;
}

export interface AuthResponse {
  accessToken: string;
  expiresIn: number;
  me: Me;
}
