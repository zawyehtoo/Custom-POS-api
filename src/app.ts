import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ConsoleLogger, Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import { config } from './config';
import { AccessGuard, Public } from './common/access';
import { CoreModule } from './common/core.module';
import { runWithContext } from './common/context';
import { ErrorFilter } from './common/errors';
import { PrismaService } from './common/prisma';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { RegistersModule } from './modules/registers/registers.module';
import { StoresModule } from './modules/stores/stores.module';
import { RolesModule } from './modules/roles/roles.module';
import { UsersModule } from './modules/users/users.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { SessionsModule } from './modules/sessions/sessions.module';
import { SalesModule } from './modules/sales/sales.module';
import { CustomersModule } from './modules/customers/customers.module';
import { ReportsModule } from './modules/reports/reports.module';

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
    CoreModule,
    AuthModule,
    OrganizationsModule,
    UsersModule,
    RolesModule,
    AuditModule,
    StoresModule,
    RegistersModule,
    CatalogModule,
    InventoryModule,
    SessionsModule,
    SalesModule,
    CustomersModule,
    ReportsModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: AccessGuard }],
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
