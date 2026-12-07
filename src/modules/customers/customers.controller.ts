import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import { createCustomerSchema, customersQuery, type CreateCustomerDto, type CustomersQueryDto } from './customers.dto';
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
}
