import type { Store } from '@prisma/client';
import { createStoreSchema, listStoresQuery, updateStoreSchema, type StoreDto } from '@zawyehtoo/shared';
import type { z } from 'zod';

// Request schemas live in @zawyehtoo/shared so the web validates with the same rules.
export { createStoreSchema, listStoresQuery, updateStoreSchema };
export type CreateStoreDto = z.output<typeof createStoreSchema>;
export type UpdateStoreDto = z.output<typeof updateStoreSchema>;
export type ListStoresQueryDto = z.output<typeof listStoresQuery>;
export type { StoreDto };

export const toStoreDto = (s: Store): StoreDto => ({
  id: s.id,
  code: s.code,
  name: s.name,
  address: s.address,
  phone: s.phone,
  timezone: s.timezone,
  receiptHeader: s.receiptHeader,
  receiptFooter: s.receiptFooter,
  status: s.status,
  createdAt: s.createdAt.toISOString(),
});
