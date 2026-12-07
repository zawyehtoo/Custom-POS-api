import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { id, pagination } from '@zawyehtoo/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import {
  createCustomerSchema,
  customersQuery,
  updateCustomerSchema,
  type CreateCustomerDto,
  type CustomersQueryDto,
  type UpdateCustomerDto,
} from './customers.dto';
import { CustomersService } from './customers.service';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @RequirePermission('customer.view')
  @Get()
  list(@Query(new ZodPipe(customersQuery)) q: CustomersQueryDto) {
    return this.customers.list(q);
  }

  @RequirePermission('customer.create')
  @Post()
  create(@Body(new ZodPipe(createCustomerSchema)) body: CreateCustomerDto) {
    return this.customers.create(body);
  }

  @RequirePermission('customer.view')
  @Get(':id')
  get(@Param('id', new ZodPipe(id)) customerId: string) {
    return this.customers.get(customerId);
  }

  @RequirePermission('customer.update')
  @Patch(':id')
  update(@Param('id', new ZodPipe(id)) customerId: string, @Body(new ZodPipe(updateCustomerSchema)) body: UpdateCustomerDto) {
    return this.customers.update(customerId, body);
  }

  /** Needs sale.view too (checked in the service). */
  @RequirePermission('customer.view')
  @Get(':id/sales')
  sales(@Param('id', new ZodPipe(id)) customerId: string, @Query(new ZodPipe(pagination)) page: z.output<typeof pagination>) {
    return this.customers.salesOf(customerId, page);
  }
}
