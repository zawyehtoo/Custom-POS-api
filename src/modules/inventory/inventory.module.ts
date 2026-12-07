import { Module } from '@nestjs/common';
import { InventoryController } from './inventory.controller';
import { InventoryRepository } from './inventory.repository';
import { InventoryService } from './inventory.service';
import { StockLedger } from './stock-ledger';

@Module({
  controllers: [InventoryController],
  providers: [InventoryService, InventoryRepository, StockLedger],
  exports: [InventoryService, StockLedger],
})
export class InventoryModule {}
