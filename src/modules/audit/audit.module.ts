import { Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { AuditRepository } from './audit.repository';
import { AuditLogsService } from './audit.service';

@Module({
  controllers: [AuditController],
  providers: [AuditLogsService, AuditRepository],
})
export class AuditModule {}
