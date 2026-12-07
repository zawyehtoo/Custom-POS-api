import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import {
  paymentMethodParam,
  updateOrganizationSchema,
  updatePaymentMethodSchema,
  updateSettingsSchema,
  type PaymentMethod,
  type UpdateOrganizationDto,
  type UpdatePaymentMethodDto,
  type UpdateSettingsDto,
} from './organizations.dto';
import { OrganizationsService } from './organizations.service';

@Controller()
export class OrganizationsController {
  constructor(private readonly orgs: OrganizationsService) {}

  @RequirePermission('organization.view')
  @Get('organizations/me')
  get() {
    return this.orgs.get();
  }

  @RequirePermission('organization.update')
  @Patch('organizations/me')
  update(@Body(new ZodPipe(updateOrganizationSchema)) body: UpdateOrganizationDto) {
    return this.orgs.rename(body.name);
  }

  @RequirePermission('organization.view', 'settings.update')
  @Get('settings')
  settings() {
    return this.orgs.settings();
  }

  @RequirePermission('settings.update')
  @Patch('settings')
  updateSettings(@Body(new ZodPipe(updateSettingsSchema)) body: UpdateSettingsDto) {
    return this.orgs.updateSettings(body);
  }

  @Get('payment-methods')
  paymentMethods() {
    return this.orgs.paymentMethods();
  }

  @RequirePermission('settings.update')
  @Patch('payment-methods/:method')
  updatePaymentMethod(
    @Param('method', new ZodPipe(paymentMethodParam)) method: PaymentMethod,
    @Body(new ZodPipe(updatePaymentMethodSchema)) body: UpdatePaymentMethodDto,
  ) {
    return this.orgs.updatePaymentMethod(method, body);
  }
}
