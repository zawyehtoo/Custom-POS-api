import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { id } from '@zawyehtoo/shared';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import {
  createRegisterSchema,
  listRegistersQuery,
  updateRegisterSchema,
  type CreateRegisterDto,
  type ListRegistersQueryDto,
  type UpdateRegisterDto,
} from './registers.dto';
import { RegistersService } from './registers.service';

@Controller('registers')
export class RegistersController {
  constructor(private readonly registers: RegistersService) {}

  @RequirePermission('store.view')
  @Get()
  list(@Query(new ZodPipe(listRegistersQuery)) query: ListRegistersQueryDto) {
    return this.registers.list(query);
  }

  @RequirePermission('register.manage')
  @Post()
  create(@Body(new ZodPipe(createRegisterSchema)) body: CreateRegisterDto) {
    return this.registers.create(body);
  }

  @RequirePermission('register.manage')
  @Patch(':id')
  update(@Param('id', new ZodPipe(id)) registerId: string, @Body(new ZodPipe(updateRegisterSchema)) body: UpdateRegisterDto) {
    return this.registers.update(registerId, body);
  }
}
