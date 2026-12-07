import { Body, Controller, Post } from '@nestjs/common';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import { productImageUploadSchema, type ProductImageUploadDto } from './catalog.dto';
import { UploadsService } from './uploads.service';

@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @RequirePermission('product.create', 'product.update')
  @Post('product-image')
  productImage(@Body(new ZodPipe(productImageUploadSchema)) body: ProductImageUploadDto) {
    return this.uploads.productImage(body);
  }
}
