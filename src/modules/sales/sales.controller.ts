import { Body, Controller, Get, Headers, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { id } from '@zawyehtoo/shared';
import { RequirePermission } from '../../common/access';
import { idempotencyKey } from '../../common/idempotency';
import { ZodPipe } from '../../common/zod.pipe';
import {
  checkoutSchema,
  referenceCheckQuery,
  salesQuery,
  type CheckoutDto,
  type ReferenceCheckQueryDto,
  type SalesQueryDto,
} from './sales.dto';
import { SalesService } from './sales.service';

/** Technical Plan Part 2 §7.3 (Checkout). */
@Controller()
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @RequirePermission('sale.create')
  @Post('sales')
  async checkout(
    @Headers('idempotency-key') key: string | undefined,
    @Body(new ZodPipe(checkoutSchema)) body: CheckoutDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { sale, created } = await this.sales.checkout(body, idempotencyKey(key));
    // 201 when the sale was created, 200 when a retry returned the existing one.
    res.status(created ? 201 : 200);
    return sale;
  }

  @RequirePermission('sale.view')
  @Get('sales')
  list(@Query(new ZodPipe(salesQuery)) q: SalesQueryDto) {
    return this.sales.list(q);
  }

  @RequirePermission('sale.view')
  @Get('sales/:id')
  get(@Param('id', new ZodPipe(id)) saleId: string) {
    return this.sales.get(saleId);
  }

  @RequirePermission('sale.create')
  @Get('payments/reference-check')
  referenceCheck(@Query(new ZodPipe(referenceCheckQuery)) q: ReferenceCheckQueryDto) {
    return this.sales.referenceCheck(q);
  }
}
