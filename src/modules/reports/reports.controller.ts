import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import type { CsvFile } from './csv';
import {
  dashboardQuery,
  inventoryReportQuery,
  salesReportQuery,
  sessionsReportQuery,
  type DashboardQueryDto,
  type InventoryReportQueryDto,
  type SalesReportQueryDto,
  type SessionsReportQueryDto,
} from './reports.dto';
import { ReportsService } from './reports.service';

/** `?format=csv` downloads the same report as a file (report.export). */
function send(res: Response, file: CsvFile): string {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  return file.body;
}

@Controller()
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @RequirePermission('dashboard.view')
  @Get('dashboard')
  dashboard(@Query(new ZodPipe(dashboardQuery)) q: DashboardQueryDto) {
    return this.reports.dashboard(q);
  }

  @RequirePermission('report.view')
  @Get('reports/sales')
  async sales(@Query(new ZodPipe(salesReportQuery)) q: SalesReportQueryDto, @Res({ passthrough: true }) res: Response) {
    return q.format === 'csv' ? send(res, await this.reports.salesCsv(q)) : this.reports.sales(q);
  }

  @RequirePermission('report.view')
  @Get('reports/inventory')
  async inventory(@Query(new ZodPipe(inventoryReportQuery)) q: InventoryReportQueryDto, @Res({ passthrough: true }) res: Response) {
    return q.format === 'csv' ? send(res, await this.reports.inventoryCsv(q)) : this.reports.inventory(q);
  }

  @RequirePermission('report.view')
  @Get('reports/sessions')
  async sessions(@Query(new ZodPipe(sessionsReportQuery)) q: SessionsReportQueryDto, @Res({ passthrough: true }) res: Response) {
    return q.format === 'csv' ? send(res, await this.reports.sessionsCsv(q)) : this.reports.sessions(q);
  }
}
