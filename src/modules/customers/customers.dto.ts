import type { Customer } from '@prisma/client';
import { createCustomerSchema, customersQuery, type CustomerDto } from '@zawyehtoo/shared';
import type { z } from 'zod';

export { createCustomerSchema, customersQuery };
export type CreateCustomerDto = z.output<typeof createCustomerSchema>;
export type CustomersQueryDto = z.output<typeof customersQuery>;
export type { CustomerDto };

export const toCustomerDto = (c: Customer): CustomerDto => ({ id: c.id, name: c.name, phone: c.phone, createdAt: c.createdAt.toISOString() });
