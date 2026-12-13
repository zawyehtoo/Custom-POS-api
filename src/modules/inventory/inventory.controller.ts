import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { id } from '@zawyehtoo/shared';
import { RequirePermission } from '../../common/access';
import { idempotencyKey } from '../../common/idempotency';
import { ZodPipe } from '../../common/zod.pipe';
import {
  adjustStockSchema,
  inventoryListQuery,
  movementsQuery,
  openingStockSchema,
  receiptsQuery,
  receiveStockSchema,
  thresholdSchema,
  type AdjustStockDto,
  type InventoryListQueryDto,
  type MovementsQueryDto,
  type OpeningStockDto,
  type ReceiptsQueryDto,
  type ReceiveStockDto,
  type ThresholdDto,
} from './inventory.dto';
import { InventoryService } from './inventory.service';

/** Technical Plan Part 2 §7.3 (Inventory) and §7.4. Store scoping is checked in the service. */
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @RequirePermission('inventory.view')
  @Get()
  list(@Query(new ZodPipe(inventoryListQuery)) q: InventoryListQueryDto) {
    return this.inventory.list(q);
  }

  @RequirePermission('inventory.adjust')
  @Post('opening')
  opening(@Body(new ZodPipe(openingStockSchema)) body: OpeningStockDto) {
    return this.inventory.opening(body);
  }

  @RequirePermission('inventory.receive')
  @Post('receipts')
  receive(@Body(new ZodPipe(receiveStockSchema)) body: ReceiveStockDto, @Headers('idempotency-key') key?: string) {
    return this.inventory.receive(body, key === undefined ? undefined : idempotencyKey(key));
  }

  @RequirePermission('inventory.view')
  @Get('receipts')
  receipts(@Query(new ZodPipe(receiptsQuery)) q: ReceiptsQueryDto) {
    return this.inventory.receipts(q);
  }

  @RequirePermission('inventory.view')
  @Get('receipts/:id')
  receipt(@Param('id', new ZodPipe(id)) receiptId: string) {
    return this.inventory.receipt(receiptId);
  }

  @RequirePermission('inventory.adjust')
  @Post('adjustments')
  adjust(@Body(new ZodPipe(adjustStockSchema)) body: AdjustStockDto, @Headers('idempotency-key') key?: string) {
    return this.inventory.adjust(body, key === undefined ? undefined : idempotencyKey(key));
  }

  @RequirePermission('inventory.adjust')
  @Put('thresholds')
  @HttpCode(200)
  threshold(@Body(new ZodPipe(thresholdSchema)) body: ThresholdDto) {
    return this.inventory.setThreshold(body);
  }

  @RequirePermission('inventory.view')
  @Get('movements')
  movements(@Query(new ZodPipe(movementsQuery)) q: MovementsQueryDto) {
    return this.inventory.movements(q);
  }
}
