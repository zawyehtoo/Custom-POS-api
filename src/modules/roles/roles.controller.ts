import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { id } from '@zawyehtoo/shared';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import { createRoleSchema, updateRoleSchema, type CreateRoleDto, type UpdateRoleDto } from './roles.dto';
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
  create(@Body(new ZodPipe(createRoleSchema)) body: CreateRoleDto) {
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
    @Body(new ZodPipe(updateRoleSchema)) body: UpdateRoleDto,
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
