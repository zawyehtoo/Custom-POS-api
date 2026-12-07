import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { id } from '@zawyehtoo/shared';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import {
  createStoreSchema,
  listStoresQuery,
  updateStoreSchema,
  type CreateStoreDto,
  type ListStoresQueryDto,
  type UpdateStoreDto,
} from './stores.dto';
import { StoresService } from './stores.service';

@Controller('stores')
export class StoresController {
  constructor(private readonly stores: StoresService) {}

  @RequirePermission('store.view')
  @Get()
  list(@Query(new ZodPipe(listStoresQuery)) query: ListStoresQueryDto) {
    return this.stores.list(query);
  }

  @RequirePermission('store.create')
  @Post()
  create(@Body(new ZodPipe(createStoreSchema)) body: CreateStoreDto) {
    return this.stores.create(body);
  }

  @RequirePermission('store.view')
  @Get(':id')
  get(@Param('id', new ZodPipe(id)) storeId: string) {
    return this.stores.get(storeId);
  }

  @RequirePermission('store.update')
  @Patch(':id')
  update(@Param('id', new ZodPipe(id)) storeId: string, @Body(new ZodPipe(updateStoreSchema)) body: UpdateStoreDto) {
    return this.stores.update(storeId, body);
  }
}
