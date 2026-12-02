import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import {
  adminResetPasswordSchema,
  createUserSchema,
  id,
  listUsersQuery,
  setRolesSchema,
  updateUserSchema,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import { UsersService } from './users.service';

@Controller()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @RequirePermission('user.view')
  @Get('roles')
  roles() {
    return this.users.listRoles();
  }

  @RequirePermission('user.view')
  @Get('users')
  list(@Query(new ZodPipe(listUsersQuery)) query: z.output<typeof listUsersQuery>) {
    return this.users.list(query);
  }

  @RequirePermission('user.create')
  @Post('users')
  create(@Body(new ZodPipe(createUserSchema)) body: z.output<typeof createUserSchema>) {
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
    @Body(new ZodPipe(updateUserSchema)) body: z.output<typeof updateUserSchema>,
  ) {
    return this.users.update(userId, body);
  }

  @RequirePermission('user.assign_role')
  @Put('users/:id/roles')
  setRoles(
    @Param('id', new ZodPipe(id)) userId: string,
    @Body(new ZodPipe(setRolesSchema)) body: z.output<typeof setRolesSchema>,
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
    @Body(new ZodPipe(adminResetPasswordSchema)) body: z.output<typeof adminResetPasswordSchema>,
  ) {
    await this.users.resetPassword(userId, body.newPassword);
  }
}
