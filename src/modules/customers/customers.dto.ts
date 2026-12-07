import type { Customer } from '@prisma/client';
import { createCustomerSchema, customersQuery, updateCustomerSchema, type CustomerDetailDto, type CustomerDto } from '@zawyehtoo/shared';
import type { z } from 'zod';

export { createCustomerSchema, customersQuery, updateCustomerSchema };
export type CreateCustomerDto = z.output<typeof createCustomerSchema>;
export type UpdateCustomerDto = z.output<typeof updateCustomerSchema>;
export type CustomersQueryDto = z.output<typeof customersQuery>;
export type { CustomerDetailDto, CustomerDto };

export interface CustomerStats {
  lifetimeSpend: string;
  salesCount: number;
  lastPurchaseAt: Date | null;
}

export const toCustomerDto = (c: Customer): CustomerDto => ({
  id: c.id,
  name: c.name,
  phone: c.phone,
  email: c.email,
  address: c.address,
  note: c.note,
  createdAt: c.createdAt.toISOString(),
});

export const toCustomerDetailDto = (c: Customer, stats: CustomerStats): CustomerDetailDto => ({
  ...toCustomerDto(c),
  lifetimeSpend: stats.lifetimeSpend,
  salesCount: stats.salesCount,
  lastPurchaseAt: stats.lastPurchaseAt?.toISOString() ?? null,
});

export const AUDITED_FIELDS = ['name', 'phone', 'email', 'address', 'note'] as const;
export const auditFields = (c: Customer) => Object.fromEntries(AUDITED_FIELDS.map((f) => [f, c[f]]));
