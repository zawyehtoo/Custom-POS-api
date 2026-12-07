import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { id } from '@zawyehtoo/shared';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import {
  createNamedSchema,
  listNamedQuery,
  updateNamedSchema,
  type CreateNamedDto,
  type ListNamedQueryDto,
  type NameKind,
  type UpdateNamedDto,
} from './catalog.dto';
import { NamesService } from './names.service';

/** GET/POST/PATCH for /categories and /brands. */
function namesController(path: string, kind: NameKind) {
  @Controller(path)
  class NamesController {
    constructor(readonly names: NamesService) {}

    @RequirePermission('product.view')
    @Get()
    list(@Query(new ZodPipe(listNamedQuery)) q: ListNamedQueryDto) {
      return this.names.list(kind, q);
    }

    @RequirePermission('product.create')
    @Post()
    create(@Body(new ZodPipe(createNamedSchema)) body: CreateNamedDto) {
      return this.names.create(kind, body);
    }

    @RequirePermission('product.update')
    @Patch(':id')
    update(@Param('id', new ZodPipe(id)) itemId: string, @Body(new ZodPipe(updateNamedSchema)) body: UpdateNamedDto) {
      return this.names.update(kind, itemId, body);
    }
  }
  return NamesController;
}

export const CategoriesController = namesController('categories', 'category');
export const BrandsController = namesController('brands', 'brand');
