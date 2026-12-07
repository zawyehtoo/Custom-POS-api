import { Module } from '@nestjs/common';
import { RolesController } from './roles.controller';
import { RolesRepository } from './roles.repository';
import { RolesAdminService } from './roles.service';

@Module({
  controllers: [RolesController],
  providers: [RolesAdminService, RolesRepository],
  exports: [RolesAdminService],
})
export class RolesModule {}
