import { Module } from '@nestjs/common';
import { StoresModule } from '../stores/stores.module';
import { RegistersController } from './registers.controller';
import { RegistersRepository } from './registers.repository';
import { RegistersService } from './registers.service';

@Module({
  imports: [StoresModule],
  controllers: [RegistersController],
  providers: [RegistersService, RegistersRepository],
  exports: [RegistersService],
})
export class RegistersModule {}
