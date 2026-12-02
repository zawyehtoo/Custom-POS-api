import { z } from 'zod';
import { isZawgyi } from '../zawgyi/detector';
import { RECORD_STATUSES } from '../enums';

export const ZAWGYI_MESSAGE = 'Text looks like Zawgyi. Please convert it to Unicode.';

export const id = z.uuid();

/** Required, trimmed text that must not be Zawgyi-encoded. */
export const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1, 'Required')
    .max(max)
    .refine((v) => !isZawgyi(v), { message: ZAWGYI_MESSAGE });

/** Optional text; an empty string or null clears the value. */
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !isZawgyi(v), { message: ZAWGYI_MESSAGE })
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

/** Non-negative decimal string with up to 2 decimal places, e.g. "25000" or "1250.50". */
export const money = z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, 'Enter an amount, e.g. 25000');

export const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email'));

/** Optional form field: an empty input counts as "not given". */
export const blankAsUndefined = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema.optional());

/** Clearable form field: an empty input clears the value (null). */
export const blankAsNull = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), schema.nullable().optional());

/** Accepts 09…, 959… or +959… and stores E.164 (+959…). */
export function normalizeMyanmarPhone(raw: string): string {
  const digits = raw.replace(/[\s-]/g, '');
  if (digits.startsWith('09')) return `+95${digits.slice(1)}`;
  if (digits.startsWith('959')) return `+${digits}`;
  return digits;
}

export const phone = z
  .string()
  .transform(normalizeMyanmarPhone)
  .pipe(z.string().regex(/^\+959\d{7,9}$/, 'Enter a Myanmar mobile number, e.g. 09xxxxxxxxx'));

export const password = z.string().min(8, 'At least 8 characters').max(128);

export const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/, '3–30 characters: letters, numbers and hyphens');

export const storeCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{2,10}$/, '2–10 letters or numbers');

export const usernameSuffix = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,29}$/, '2–30 characters: letters, numbers, dot, dash, underscore');

export const recordStatus = z.enum(RECORD_STATUSES);

export const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export interface Paginated<T> {
  data: T[];
  page: number;
  pageSize: number;
  total: number;
}
