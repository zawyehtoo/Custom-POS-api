import type { Organization, PaymentMethodSetting } from '@prisma/client';
import {
  paymentMethodParam,
  updateOrganizationSchema,
  updatePaymentMethodSchema,
  updateSettingsSchema,
  type OrganizationDto,
  type PaymentMethod,
  type PaymentMethodSettingDto,
  type SettingsDto,
} from '@zawyehtoo/shared';
import type { z } from 'zod';

export { paymentMethodParam, updateOrganizationSchema, updatePaymentMethodSchema, updateSettingsSchema };
export type UpdateOrganizationDto = z.output<typeof updateOrganizationSchema>;
export type UpdateSettingsDto = z.output<typeof updateSettingsSchema>;
export type UpdatePaymentMethodDto = z.output<typeof updatePaymentMethodSchema>;
export type { OrganizationDto, PaymentMethod, PaymentMethodSettingDto, SettingsDto };

export const toOrganizationDto = (o: Organization): OrganizationDto => ({
  id: o.id,
  name: o.name,
  slug: o.slug,
  currency: o.currency,
  status: o.status,
  createdAt: o.createdAt.toISOString(),
});

export const toSettingsDto = (o: Organization): SettingsDto => ({
  currency: o.currency,
  currencyPrecision: o.currencyPrecision,
  cashRoundingIncrement: o.cashRoundingIncrement,
  allowNegativeStock: o.allowNegativeStock,
});

export const toPaymentMethodSettingDto = (method: PaymentMethod, row: PaymentMethodSetting): PaymentMethodSettingDto => ({
  method,
  enabled: row.enabled,
  label: row.label,
});
