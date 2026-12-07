import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { id, MAX_IMPORT_BYTES } from '@zawyehtoo/shared';
import { RequirePermission } from '../../common/access';
import { AppError } from '../../common/errors';
import { ZodPipe } from '../../common/zod.pipe';
import {
  addBarcodeSchema,
  createProductSchema,
  createVariantSchema,
  importQuery,
  listProductsQuery,
  updateProductSchema,
  updateVariantSchema,
  variantLookupQuery,
  variantSearchQuery,
  type AddBarcodeDto,
  type CreateProductDto,
  type CreateVariantDto,
  type ImportQueryDto,
  type ListProductsQueryDto,
  type UpdateProductDto,
  type UpdateVariantDto,
  type VariantLookupQueryDto,
  type VariantSearchQueryDto,
} from './catalog.dto';
import { IMPORT_TEMPLATE, ImportService } from './import.service';
import { ProductsService } from './products.service';

const uuid = new ZodPipe(id);

@Controller('products')
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly imports: ImportService,
  ) {}

  @RequirePermission('product.view')
  @Get()
  list(@Query(new ZodPipe(listProductsQuery)) q: ListProductsQueryDto) {
    return this.products.list(q);
  }

  @RequirePermission('product.create')
  @Post()
  create(@Body(new ZodPipe(createProductSchema)) body: CreateProductDto) {
    return this.products.create(body);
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
  import(@Query(new ZodPipe(importQuery)) q: ImportQueryDto, @UploadedFile() file?: { buffer: Buffer }) {
    if (!file) throw new AppError('VALIDATION_ERROR', 'Choose a CSV file', [{ path: 'file', message: 'Required' }]);
    return q.mode === 'commit' ? this.imports.commit(file.buffer, q.storeId) : this.imports.validate(file.buffer, q.storeId);
  }

  @RequirePermission('product.view')
  @Get(':id')
  get(@Param('id', uuid) productId: string) {
    return this.products.get(productId);
  }

  @RequirePermission('product.update')
  @Patch(':id')
  update(@Param('id', uuid) productId: string, @Body(new ZodPipe(updateProductSchema)) body: UpdateProductDto) {
    return this.products.update(productId, body);
  }

  @RequirePermission('product.update')
  @Post(':id/variants')
  addVariant(@Param('id', uuid) productId: string, @Body(new ZodPipe(createVariantSchema)) body: CreateVariantDto) {
    return this.products.addVariant(productId, body);
  }
}

@Controller('variants')
export class VariantsController {
  constructor(private readonly products: ProductsService) {}

  @RequirePermission('pos.access', 'product.view')
  @Get('search')
  search(@Query(new ZodPipe(variantSearchQuery)) q: VariantSearchQueryDto) {
    return this.products.search(q);
  }

  @RequirePermission('pos.access', 'product.view')
  @Get('lookup')
  lookup(@Query(new ZodPipe(variantLookupQuery)) q: VariantLookupQueryDto) {
    return this.products.lookup(q);
  }

  @RequirePermission('product.update')
  @Patch(':id')
  update(@Param('id', uuid) variantId: string, @Body(new ZodPipe(updateVariantSchema)) body: UpdateVariantDto) {
    return this.products.updateVariant(variantId, body);
  }

  @RequirePermission('product.update')
  @Post(':id/barcodes')
  addBarcode(@Param('id', uuid) variantId: string, @Body(new ZodPipe(addBarcodeSchema)) body: AddBarcodeDto) {
    return this.products.addBarcode(variantId, body);
  }

  @RequirePermission('product.update')
  @Delete(':id/barcodes/:barcodeId')
  @HttpCode(204)
  removeBarcode(@Param('id', uuid) variantId: string, @Param('barcodeId', uuid) barcodeId: string) {
    return this.products.removeBarcode(variantId, barcodeId);
  }
}
