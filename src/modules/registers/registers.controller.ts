import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import {
  createRegisterSchema,
  id,
  listRegistersQuery,
  updateRegisterSchema,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import { RegistersService } from './registers.service';

@Controller('registers')
export class RegistersController {
  constructor(private readonly registers: RegistersService) {}

  @RequirePermission('store.view')
  @Get()
  list(@Query(new ZodPipe(listRegistersQuery)) query: z.output<typeof listRegistersQuery>) {
    return this.registers.list(query);
  }

  @RequirePermission('register.manage')
  @Post()
  create(@Body(new ZodPipe(createRegisterSchema)) body: z.output<typeof createRegisterSchema>) {
    return this.registers.create(body);
  }

  @RequirePermission('register.manage')
  @Patch(':id')
  update(
    @Param('id', new ZodPipe(id)) registerId: string,
    @Body(new ZodPipe(updateRegisterSchema)) body: z.output<typeof updateRegisterSchema>,
  ) {
    return this.registers.update(registerId, body);
  }
}
