import { Inject, Injectable } from '@nestjs/common';
import type { Organization, PaymentMethodSetting, Prisma } from '@prisma/client';
import type { PaymentMethod } from '@zawyehtoo/shared';
import { PrismaService, TENANT_PRISMA, type Db, type TenantPrisma } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';

@Injectable()
export class OrganizationsRepository extends TenantRepository {
  constructor(
    @Inject(TENANT_PRISMA) db: TenantPrisma,
    // Organization is not tenant-owned (it IS the tenant), so it is read and written through the unscoped client.
    private readonly prisma: PrismaService,
  ) {
    super(db);
  }

  findOrThrow(id: string): Promise<Organization> {
    return this.prisma.organization.findUniqueOrThrow({ where: { id } });
  }

  /** Unscoped transaction, for organization writes. */
  organizationTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(fn);
  }

  update(tx: Prisma.TransactionClient, id: string, data: Prisma.OrganizationUpdateInput): Promise<Organization> {
    return tx.organization.update({ where: { id }, data });
  }

  findPaymentMethods(): Promise<PaymentMethodSetting[]> {
    return this.db.paymentMethodSetting.findMany();
  }

  findPaymentMethodOrThrow(organizationId: string, method: PaymentMethod): Promise<PaymentMethodSetting> {
    return this.db.paymentMethodSetting.findUniqueOrThrow({ where: { organizationId_method: { organizationId, method } } });
  }

  updatePaymentMethod(
    tx: Db,
    organizationId: string,
    method: PaymentMethod,
    data: Prisma.PaymentMethodSettingUpdateInput,
  ): Promise<PaymentMethodSetting> {
    return tx.paymentMethodSetting.update({ where: { organizationId_method: { organizationId, method } }, data });
  }
}
