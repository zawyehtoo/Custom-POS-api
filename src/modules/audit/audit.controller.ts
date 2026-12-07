import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import { listAuditLogsQuery, type ListAuditLogsQueryDto } from './audit.dto';
import { AuditLogsService } from './audit.service';

@Controller('audit-logs')
export class AuditController {
  constructor(private readonly logs: AuditLogsService) {}

  @RequirePermission('audit.view')
  @Get()
  list(@Query(new ZodPipe(listAuditLogsQuery)) q: ListAuditLogsQueryDto) {
    return this.logs.list(q);
  }
}
