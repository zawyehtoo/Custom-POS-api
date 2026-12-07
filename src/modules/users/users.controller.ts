import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { id } from '@zawyehtoo/shared';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import {
  adminResetPasswordSchema,
  createUserSchema,
  listUsersQuery,
  setRolesSchema,
  updateUserSchema,
  type AdminResetPasswordDto,
  type CreateUserDto,
  type ListUsersQueryDto,
  type SetRolesDto,
  type UpdateUserDto,
} from './users.dto';
import { UsersService } from './users.service';

@Controller()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @RequirePermission('user.view')
  @Get('users')
  list(@Query(new ZodPipe(listUsersQuery)) query: ListUsersQueryDto) {
    return this.users.list(query);
  }

  @RequirePermission('user.create')
  @Post('users')
  create(@Body(new ZodPipe(createUserSchema)) body: CreateUserDto) {
    return this.users.create(body);
  }

  @RequirePermission('user.view')
  @Get('users/:id')
  get(@Param('id', new ZodPipe(id)) userId: string) {
    return this.users.get(userId);
  }

  @RequirePermission('user.update')
  @Patch('users/:id')
  update(
    @Param('id', new ZodPipe(id)) userId: string,
    @Body(new ZodPipe(updateUserSchema)) body: UpdateUserDto,
  ) {
    return this.users.update(userId, body);
  }

  @RequirePermission('user.assign_role')
  @Put('users/:id/roles')
  setRoles(
    @Param('id', new ZodPipe(id)) userId: string,
    @Body(new ZodPipe(setRolesSchema)) body: SetRolesDto,
  ) {
    return this.users.setRoles(userId, body.roles);
  }

  @RequirePermission('user.deactivate')
  @HttpCode(200)
  @Post('users/:id/deactivate')
  deactivate(@Param('id', new ZodPipe(id)) userId: string) {
    return this.users.setActive(userId, false);
  }

  @RequirePermission('user.deactivate')
  @HttpCode(200)
  @Post('users/:id/activate')
  activate(@Param('id', new ZodPipe(id)) userId: string) {
    return this.users.setActive(userId, true);
  }

  @RequirePermission('user.update')
  @HttpCode(204)
  @Post('users/:id/reset-password')
  async resetPassword(
    @Param('id', new ZodPipe(id)) userId: string,
    @Body(new ZodPipe(adminResetPasswordSchema)) body: AdminResetPasswordDto,
  ) {
    await this.users.resetPassword(userId, body.newPassword);
  }
}
