import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import {
  paymentMethodParam,
  updateOrganizationSchema,
  updatePaymentMethodSchema,
  updateSettingsSchema,
  type PaymentMethod,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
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
  update(@Body(new ZodPipe(updateOrganizationSchema)) body: z.output<typeof updateOrganizationSchema>) {
    return this.orgs.rename(body.name);
  }

  @RequirePermission('organization.view', 'settings.update')
  @Get('settings')
  settings() {
    return this.orgs.settings();
  }

  @RequirePermission('settings.update')
  @Patch('settings')
  updateSettings(@Body(new ZodPipe(updateSettingsSchema)) body: z.output<typeof updateSettingsSchema>) {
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
    @Body(new ZodPipe(updatePaymentMethodSchema)) body: z.output<typeof updatePaymentMethodSchema>,
  ) {
    return this.orgs.updatePaymentMethod(method, body);
  }
}
