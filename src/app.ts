import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ConsoleLogger, Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import { config } from './config';
import { AccessGuard, AccessService, Public, RolesService } from './common/access';
import { AuditService } from './common/audit.service';
import { runWithContext } from './common/context';
import { ErrorFilter } from './common/errors';
import { PrismaService, scopeToTenant, TENANT_PRISMA } from './common/prisma';
import { AuditController } from './modules/audit/audit.controller';
import { AuthController, MeController } from './modules/auth/auth.controller';
import { AuthService } from './modules/auth/auth.service';
import { MailerService } from './modules/auth/mailer.service';
import { OrganizationsController } from './modules/organizations/organizations.controller';
import { OrganizationsService } from './modules/organizations/organizations.service';
import { RegistersController } from './modules/registers/registers.controller';
import { RegistersService } from './modules/registers/registers.service';
import { StoresController } from './modules/stores/stores.controller';
import { StoresService } from './modules/stores/stores.service';
import { RolesController } from './modules/roles/roles.controller';
import { RolesAdminService } from './modules/roles/roles.service';
import { UsersController } from './modules/users/users.controller';
import {
  BrandsController,
  CategoriesController,
  ProductsController,
  UploadsController,
  VariantsController,
} from './modules/catalog/catalog.controller';
import { CatalogService } from './modules/catalog/catalog.service';
import { ImportService } from './modules/catalog/import.service';
import { NamesService } from './modules/catalog/names.service';
import { UploadsService } from './modules/catalog/uploads.service';
import { InventoryController } from './modules/inventory/inventory.controller';
import { InventoryService } from './modules/inventory/inventory.service';
import { UsersService } from './modules/users/users.service';

@Controller('health')
class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  async health() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { ok: true };
  }
}

@Module({
  imports: [
    JwtModule.register({
      global: true,
      secret: config.JWT_SECRET,
      signOptions: { expiresIn: config.ACCESS_TOKEN_TTL_SECONDS },
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: config.THROTTLE_LIMIT }]),
  ],
  controllers: [
    HealthController,
    AuthController,
    MeController,
    OrganizationsController,
    StoresController,
    RegistersController,
    UsersController,
    RolesController,
    CategoriesController,
    BrandsController,
    ProductsController,
    VariantsController,
    UploadsController,
    InventoryController,
    AuditController,
  ],
  providers: [
    PrismaService,
    { provide: TENANT_PRISMA, useFactory: scopeToTenant, inject: [PrismaService] },
    RolesService,
    AccessService,
    AuditService,
    MailerService,
    AuthService,
    OrganizationsService,
    StoresService,
    RegistersService,
    UsersService,
    RolesAdminService,
    CatalogService,
    NamesService,
    ImportService,
    UploadsService,
    InventoryService,
    { provide: APP_GUARD, useClass: AccessGuard },
  ],
})
export class AppModule {}

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger:
      config.NODE_ENV === 'test'
        ? ['error']
        : new ConsoleLogger({ json: config.NODE_ENV === 'production' }),
  });
  app.set('trust proxy', 1); // behind Caddy (Technical Plan §1.1)
  app.use(cookieParser());
  app.use((req: { headers: Record<string, unknown>; ip?: string }, _res: unknown, next: () => void) =>
    runWithContext({ requestId: String(req.headers['x-request-id'] ?? randomUUID()), ip: req.ip }, next),
  );
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();
  return app;
}
