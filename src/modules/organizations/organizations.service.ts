import { Injectable } from '@nestjs/common';
import { PAYMENT_METHODS } from '@zawyehtoo/shared';
import { AuditService } from '../../common/audit.service';
import { assertCan, auth, can } from '../../common/context';
import { AppError } from '../../common/errors';
import {
  toOrganizationDto,
  toPaymentMethodSettingDto,
  toSettingsDto,
  type OrganizationDto,
  type PaymentMethod,
  type PaymentMethodSettingDto,
  type SettingsDto,
  type UpdatePaymentMethodDto,
  type UpdateSettingsDto,
} from './organizations.dto';
import { OrganizationsRepository } from './organizations.repository';

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly orgs: OrganizationsRepository,
    private readonly audit: AuditService,
  ) {}

  private org() {
    return this.orgs.findOrThrow(auth().orgId);
  }

  // Organization-level data: a store-scoped grant of these permissions is not enough.
  async get(): Promise<OrganizationDto> {
    assertCan('organization.view');
    return toOrganizationDto(await this.org());
  }

  async rename(name: string): Promise<OrganizationDto> {
    assertCan('organization.update');
    const before = await this.org();
    await this.orgs.organizationTransaction(async (tx) => {
      await this.orgs.update(tx, before.id, { name });
      await this.audit.record(tx, {
        action: 'organization.updated',
        resourceType: 'Organization',
        resourceId: before.id,
        before: { name: before.name },
        after: { name },
      });
    });
    return this.get();
  }

  async settings(): Promise<SettingsDto> {
    if (!can('settings.update')) assertCan('organization.view');
    return toSettingsDto(await this.org());
  }

  async updateSettings(input: UpdateSettingsDto): Promise<SettingsDto> {
    assertCan('settings.update');
    const before = await this.settings();
    await this.orgs.organizationTransaction(async (tx) => {
      await this.orgs.update(tx, auth().orgId, input);
      await this.audit.record(tx, {
        action: 'settings.updated',
        resourceType: 'Organization',
        resourceId: auth().orgId,
        before,
        after: input,
      });
    });
    return this.settings();
  }

  async paymentMethods(): Promise<PaymentMethodSettingDto[]> {
    const rows = await this.orgs.findPaymentMethods();
    // Keep the fixed display order of PAYMENT_METHODS.
    return PAYMENT_METHODS.flatMap((method) => {
      const row = rows.find((r) => r.method === method);
      return row ? [toPaymentMethodSettingDto(method, row)] : [];
    });
  }

  async updatePaymentMethod(method: PaymentMethod, input: UpdatePaymentMethodDto): Promise<PaymentMethodSettingDto> {
    assertCan('settings.update');
    if (method === 'CASH' && input.enabled === false) {
      throw new AppError('VALIDATION_ERROR', 'Cash cannot be disabled', [
        { path: 'enabled', message: 'Cash cannot be disabled' },
      ]);
    }
    const { orgId } = auth();
    const before = await this.orgs.findPaymentMethodOrThrow(orgId, method);
    const after = await this.orgs.transaction(async (tx) => {
      const row = await this.orgs.updatePaymentMethod(tx, orgId, method, input);
      await this.audit.record(tx, {
        action: 'payment_method.updated',
        resourceType: 'PaymentMethodSetting',
        resourceId: method,
        before: { enabled: before.enabled, label: before.label },
        after: input,
      });
      return row;
    });
    return toPaymentMethodSettingDto(method, after);
  }
}
