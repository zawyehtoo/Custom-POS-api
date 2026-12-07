import { Module } from '@nestjs/common';
import { AuthController, MeController } from './auth.controller';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { MailerService } from './mailer.service';

@Module({
  controllers: [AuthController, MeController],
  providers: [AuthService, AuthRepository, MailerService],
  exports: [AuthService],
})
export class AuthModule {}
