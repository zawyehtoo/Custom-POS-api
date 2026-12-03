import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { createRoleSchema, id, updateRoleSchema } from '@zawyehtoo/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import { RolesAdminService } from './roles.service';

@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesAdminService) {}

  @RequirePermission('user.view', 'role.manage')
  @Get()
  list() {
    return this.roles.list();
  }

  @RequirePermission('role.manage')
  @Post()
  create(@Body(new ZodPipe(createRoleSchema)) body: z.output<typeof createRoleSchema>) {
    return this.roles.create(body);
  }

  @RequirePermission('user.view', 'role.manage')
  @Get(':id')
  get(@Param('id', new ZodPipe(id)) roleId: string) {
    return this.roles.get(roleId);
  }

  @RequirePermission('role.manage')
  @Patch(':id')
  update(
    @Param('id', new ZodPipe(id)) roleId: string,
    @Body(new ZodPipe(updateRoleSchema)) body: z.output<typeof updateRoleSchema>,
  ) {
    return this.roles.update(roleId, body);
  }

  @RequirePermission('role.manage')
  @HttpCode(200)
  @Post(':id/deactivate')
  deactivate(@Param('id', new ZodPipe(id)) roleId: string) {
    return this.roles.setActive(roleId, false);
  }

  @RequirePermission('role.manage')
  @HttpCode(200)
  @Post(':id/activate')
  activate(@Param('id', new ZodPipe(id)) roleId: string) {
    return this.roles.setActive(roleId, true);
  }
}
