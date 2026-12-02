import { Inject, Injectable } from '@nestjs/common';
import type {
  OrganizationDto,
  PaymentMethod,
  PaymentMethodSettingDto,
  SettingsDto,
  updatePaymentMethodSchema,
  updateSettingsSchema,
} from '@zawyehtoo/shared';
import { PAYMENT_METHODS } from '@zawyehtoo/shared';
import type { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { auth } from '../../common/context';
import { AppError } from '../../common/errors';
import { PrismaService, TENANT_PRISMA, type TenantPrisma } from '../../common/prisma';

@Injectable()
export class OrganizationsService {
  constructor(
    // Organization is not tenant-owned (it IS the tenant), so it is read by id from the unscoped client.
    private readonly prisma: PrismaService,
    @Inject(TENANT_PRISMA) private readonly db: TenantPrisma,
    private readonly audit: AuditService,
  ) {}

  private org() {
    return this.prisma.organization.findUniqueOrThrow({ where: { id: auth().orgId } });
  }

  async get(): Promise<OrganizationDto> {
    const o = await this.org();
    return { id: o.id, name: o.name, slug: o.slug, currency: o.currency, status: o.status, createdAt: o.createdAt.toISOString() };
  }

  async rename(name: string): Promise<OrganizationDto> {
    const before = await this.org();
    await this.prisma.$transaction(async (tx) => {
      await tx.organization.update({ where: { id: before.id }, data: { name } });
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
    const o = await this.org();
    return {
      currency: o.currency,
      currencyPrecision: o.currencyPrecision,
      cashRoundingIncrement: o.cashRoundingIncrement,
      allowNegativeStock: o.allowNegativeStock,
    };
  }

  async updateSettings(input: z.output<typeof updateSettingsSchema>): Promise<SettingsDto> {
    const before = await this.settings();
    await this.prisma.$transaction(async (tx) => {
      await tx.organization.update({ where: { id: auth().orgId }, data: input });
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
    const rows = await this.db.paymentMethodSetting.findMany();
    // Keep the fixed display order of PAYMENT_METHODS.
    return PAYMENT_METHODS.flatMap((method) => {
      const row = rows.find((r) => r.method === method);
      return row ? [{ method, enabled: row.enabled, label: row.label }] : [];
    });
  }

  async updatePaymentMethod(
    method: PaymentMethod,
    input: z.output<typeof updatePaymentMethodSchema>,
  ): Promise<PaymentMethodSettingDto> {
    if (method === 'CASH' && input.enabled === false) {
      throw new AppError('VALIDATION_ERROR', 'Cash cannot be disabled', [
        { path: 'enabled', message: 'Cash cannot be disabled' },
      ]);
    }
    const where = { organizationId_method: { organizationId: auth().orgId, method } };
    const before = await this.db.paymentMethodSetting.findUniqueOrThrow({ where });
    const after = await this.db.$transaction(async (tx) => {
      const row = await tx.paymentMethodSetting.update({ where, data: input });
      await this.audit.record(tx, {
        action: 'payment_method.updated',
        resourceType: 'PaymentMethodSetting',
        resourceId: method,
        before: { enabled: before.enabled, label: before.label },
        after: input,
      });
      return row;
    });
    return { method, enabled: after.enabled, label: after.label };
  }
}
