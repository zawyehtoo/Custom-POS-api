import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import {
  adjustStockSchema,
  id,
  inventoryListQuery,
  movementsQuery,
  openingStockSchema,
  receiptsQuery,
  receiveStockSchema,
  thresholdSchema,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import { InventoryService } from './inventory.service';

type Out<T extends z.ZodType> = z.output<T>;

/** Technical Plan Part 2 §7.3 (Inventory) and §7.4. Store scoping is checked in the service. */
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @RequirePermission('inventory.view')
  @Get()
  list(@Query(new ZodPipe(inventoryListQuery)) q: Out<typeof inventoryListQuery>) {
    return this.inventory.list(q);
  }

  @RequirePermission('inventory.adjust')
  @Post('opening')
  opening(@Body(new ZodPipe(openingStockSchema)) body: Out<typeof openingStockSchema>) {
    return this.inventory.opening(body);
  }

  @RequirePermission('inventory.receive')
  @Post('receipts')
  receive(@Body(new ZodPipe(receiveStockSchema)) body: Out<typeof receiveStockSchema>) {
    return this.inventory.receive(body);
  }

  @RequirePermission('inventory.view')
  @Get('receipts')
  receipts(@Query(new ZodPipe(receiptsQuery)) q: Out<typeof receiptsQuery>) {
    return this.inventory.receipts(q);
  }

  @RequirePermission('inventory.view')
  @Get('receipts/:id')
  receipt(@Param('id', new ZodPipe(id)) receiptId: string) {
    return this.inventory.receipt(receiptId);
  }

  @RequirePermission('inventory.adjust')
  @Post('adjustments')
  adjust(@Body(new ZodPipe(adjustStockSchema)) body: Out<typeof adjustStockSchema>) {
    return this.inventory.adjust(body);
  }

  @RequirePermission('inventory.adjust')
  @Put('thresholds')
  @HttpCode(200)
  threshold(@Body(new ZodPipe(thresholdSchema)) body: Out<typeof thresholdSchema>) {
    return this.inventory.setThreshold(body);
  }

  @RequirePermission('inventory.view')
  @Get('movements')
  movements(@Query(new ZodPipe(movementsQuery)) q: Out<typeof movementsQuery>) {
    return this.inventory.movements(q);
  }
}
