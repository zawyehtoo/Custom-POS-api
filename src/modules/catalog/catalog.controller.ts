import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  addBarcodeSchema,
  createNamedSchema,
  createProductSchema,
  createVariantSchema,
  id,
  importQuery,
  listNamedQuery,
  listProductsQuery,
  MAX_IMPORT_BYTES,
  productImageUploadSchema,
  updateNamedSchema,
  updateProductSchema,
  updateVariantSchema,
  variantLookupQuery,
  variantSearchQuery,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../common/access';
import { AppError } from '../../common/errors';
import { ZodPipe } from '../../common/zod.pipe';
import { CatalogService } from './catalog.service';
import { IMPORT_TEMPLATE, ImportService } from './import.service';
import { NamesService, type NameKind } from './names.service';
import { UploadsService } from './uploads.service';

type Out<T extends z.ZodType> = z.output<T>;
const uuid = new ZodPipe(id);

/** GET/POST/PATCH for /categories and /brands. */
function namesController(path: string, kind: NameKind) {
  @Controller(path)
  class NamesController {
    constructor(readonly names: NamesService) {}

    @RequirePermission('product.view')
    @Get()
    list(@Query(new ZodPipe(listNamedQuery)) q: Out<typeof listNamedQuery>) {
      return this.names.list(kind, q);
    }

    @RequirePermission('product.create')
    @Post()
    create(@Body(new ZodPipe(createNamedSchema)) body: Out<typeof createNamedSchema>) {
      return this.names.create(kind, body);
    }

    @RequirePermission('product.update')
    @Patch(':id')
    update(@Param('id', uuid) itemId: string, @Body(new ZodPipe(updateNamedSchema)) body: Out<typeof updateNamedSchema>) {
      return this.names.update(kind, itemId, body);
    }
  }
  return NamesController;
}

export const CategoriesController = namesController('categories', 'category');
export const BrandsController = namesController('brands', 'brand');

@Controller('products')
export class ProductsController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly imports: ImportService,
  ) {}

  @RequirePermission('product.view')
  @Get()
  list(@Query(new ZodPipe(listProductsQuery)) q: Out<typeof listProductsQuery>) {
    return this.catalog.list(q);
  }

  @RequirePermission('product.create')
  @Post()
  create(@Body(new ZodPipe(createProductSchema)) body: Out<typeof createProductSchema>) {
    return this.catalog.create(body);
  }

  // Before ':id' so "import" isn't read as an id.
  @RequirePermission('product.import')
  @Get('import/template')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="product-import-template.csv"')
  template() {
    return IMPORT_TEMPLATE;
  }

  @RequirePermission('product.import')
  @Post('import')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMPORT_BYTES, files: 1 } }))
  import(@Query(new ZodPipe(importQuery)) q: Out<typeof importQuery>, @UploadedFile() file?: { buffer: Buffer }) {
    if (!file) throw new AppError('VALIDATION_ERROR', 'Choose a CSV file', [{ path: 'file', message: 'Required' }]);
    return q.mode === 'commit' ? this.imports.commit(file.buffer, q.storeId) : this.imports.validate(file.buffer, q.storeId);
  }

  @RequirePermission('product.view')
  @Get(':id')
  get(@Param('id', uuid) productId: string) {
    return this.catalog.get(productId);
  }

  @RequirePermission('product.update')
  @Patch(':id')
  update(@Param('id', uuid) productId: string, @Body(new ZodPipe(updateProductSchema)) body: Out<typeof updateProductSchema>) {
    return this.catalog.update(productId, body);
  }

  @RequirePermission('product.update')
  @Post(':id/variants')
  addVariant(@Param('id', uuid) productId: string, @Body(new ZodPipe(createVariantSchema)) body: Out<typeof createVariantSchema>) {
    return this.catalog.addVariant(productId, body);
  }
}

@Controller('variants')
export class VariantsController {
  constructor(private readonly catalog: CatalogService) {}

  @RequirePermission('pos.access', 'product.view')
  @Get('search')
  search(@Query(new ZodPipe(variantSearchQuery)) q: Out<typeof variantSearchQuery>) {
    return this.catalog.search(q);
  }

  @RequirePermission('pos.access', 'product.view')
  @Get('lookup')
  lookup(@Query(new ZodPipe(variantLookupQuery)) q: Out<typeof variantLookupQuery>) {
    return this.catalog.lookup(q);
  }

  @RequirePermission('product.update')
  @Patch(':id')
  update(@Param('id', uuid) variantId: string, @Body(new ZodPipe(updateVariantSchema)) body: Out<typeof updateVariantSchema>) {
    return this.catalog.updateVariant(variantId, body);
  }

  @RequirePermission('product.update')
  @Post(':id/barcodes')
  addBarcode(@Param('id', uuid) variantId: string, @Body(new ZodPipe(addBarcodeSchema)) body: Out<typeof addBarcodeSchema>) {
    return this.catalog.addBarcode(variantId, body);
  }

  @RequirePermission('product.update')
  @Delete(':id/barcodes/:barcodeId')
  @HttpCode(204)
  removeBarcode(@Param('id', uuid) variantId: string, @Param('barcodeId', uuid) barcodeId: string) {
    return this.catalog.removeBarcode(variantId, barcodeId);
  }
}

@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @RequirePermission('product.create', 'product.update')
  @Post('product-image')
  productImage(@Body(new ZodPipe(productImageUploadSchema)) body: Out<typeof productImageUploadSchema>) {
    return this.uploads.productImage(body);
  }
}
