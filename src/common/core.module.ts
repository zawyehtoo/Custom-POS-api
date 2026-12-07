import { Global, Module } from '@nestjs/common';
import { AccessService, RolesService } from './access';
import { AuditService } from './audit.service';
import { PrismaService, scopeToTenant, TENANT_PRISMA } from './prisma';

/** Database clients, audit and access lookups: available to every feature module. */
@Global()
@Module({
  providers: [
    PrismaService,
    { provide: TENANT_PRISMA, useFactory: scopeToTenant, inject: [PrismaService] },
    RolesService,
    AccessService,
    AuditService,
  ],
  exports: [PrismaService, TENANT_PRISMA, RolesService, AccessService, AuditService],
})
export class CoreModule {}
