import { Module } from '@nestjs/common';
import { StoresModule } from '../stores/stores.module';
import { ImportService } from './import.service';
import { BrandsController, CategoriesController } from './names.controller';
import { NamesRepository } from './names.repository';
import { NamesService } from './names.service';
import { ProductsController, VariantsController } from './products.controller';
import { ProductsRepository } from './products.repository';
import { ProductsService } from './products.service';
import { UploadsController } from './uploads.controller';
import { UploadsService } from './uploads.service';

@Module({
  imports: [StoresModule],
  controllers: [CategoriesController, BrandsController, ProductsController, VariantsController, UploadsController],
  providers: [ProductsService, ProductsRepository, NamesService, NamesRepository, ImportService, UploadsService],
  exports: [ProductsService],
})
export class CatalogModule {}
