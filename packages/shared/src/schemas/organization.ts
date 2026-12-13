import { z } from 'zod';
import { optionalText, recordStatus, storeCode, text, id, pagination } from './common';
import { PAYMENT_METHODS, type PaymentMethod, type RecordStatus } from '../enums';

// ─── Organization and settings ──────────────────────────

export const updateOrganizationSchema = z.object({ name: text(120) });

export const updateSettingsSchema = z
  .object({
    cashRoundingIncrement: z.literal([0, 50, 100]).optional(),
    allowNegativeStock: z.boolean().optional(),
  })
  .strict();

export const paymentMethodParam = z.enum(PAYMENT_METHODS);
export const updatePaymentMethodSchema = z
  .object({ enabled: z.boolean().optional(), label: optionalText(40) })
  .strict();

export interface OrganizationDto {
  id: string;
  name: string;
  slug: string;
  currency: string;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: string;
}

export interface SettingsDto {
  currency: string;
  currencyPrecision: number;
  cashRoundingIncrement: number;
  allowNegativeStock: boolean;
}

export interface PaymentMethodSettingDto {
  method: PaymentMethod;
  enabled: boolean;
  label: string | null;
}

// ─── Stores ─────────────────────────────────────────────

/**
 * An IANA zone the runtime knows, or UTC. Checked through its canonical name because the
 * supported list may hold the legacy alias (V8 lists Asia/Rangoon, not Asia/Yangon).
 */
function isTimeZone(tz: string): boolean {
  try {
    const canonical = new Intl.DateTimeFormat('en', { timeZone: tz }).resolvedOptions().timeZone;
    return canonical === 'UTC' || Intl.supportedValuesOf('timeZone').includes(canonical);
  } catch {
    return false;
  }
}

export const createStoreSchema = z.object({
  code: storeCode,
  name: text(120),
  address: optionalText(300),
  phone: optionalText(40),
  timezone: z.string().refine(isTimeZone, 'Unknown time zone').default('Asia/Yangon'),
  receiptHeader: optionalText(300),
  receiptFooter: optionalText(300),
});
export type CreateStoreInput = z.input<typeof createStoreSchema>;

// Store code is immutable (P8), so it is not accepted here.
export const updateStoreSchema = z
  .object({
    name: text(120).optional(),
    address: optionalText(300),
    phone: optionalText(40),
    receiptHeader: optionalText(300),
    receiptFooter: optionalText(300),
    status: recordStatus.optional(),
  })
  .strict();
export type UpdateStoreInput = z.input<typeof updateStoreSchema>;

export const listStoresQuery = pagination.extend({ status: recordStatus.optional() });

export interface StoreDto {
  id: string;
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  timezone: string;
  receiptHeader: string | null;
  receiptFooter: string | null;
  status: RecordStatus;
  createdAt: string;
}

// ─── Registers ──────────────────────────────────────────

export const createRegisterSchema = z.object({ storeId: id, name: text(60) });
export const updateRegisterSchema = z
  .object({ name: text(60).optional(), status: recordStatus.optional() })
  .strict();
export const listRegistersQuery = z.object({ storeId: id.optional() });

export interface RegisterDto {
  id: string;
  storeId: string;
  name: string;
  status: RecordStatus;
  createdAt: string;
  /** Who is using it right now (PRD §9.2 register select). */
  openSession: { id: string; openedBy: { id: string; name: string }; openedAt: string } | null;
}
