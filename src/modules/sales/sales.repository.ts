import { Injectable } from '@nestjs/common';
import type { PaymentMethod, Prisma, Sale } from '@prisma/client';
import type { Db } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';
import { saleInclude, saleVariantInclude, type SaleRow, type SaleVariant } from './sales.dto';

@Injectable()
export class SalesRepository extends TenantRepository {
  findByIdempotencyKey(orgId: string, idempotencyKey: string): Promise<{ id: string; requestHash: string } | null> {
    return this.db.sale.findUnique({
      where: { organizationId_idempotencyKey: { organizationId: orgId, idempotencyKey } },
      select: { id: true, requestHash: true },
    });
  }

  findVariants(tx: Db, ids: string[]): Promise<SaleVariant[]> {
    return tx.productVariant.findMany({ where: { id: { in: ids } }, include: saleVariantInclude });
  }

  findOrganization(tx: Db, orgId: string) {
    return tx.organization.findUniqueOrThrow({ where: { id: orgId } });
  }

  /** The session's store and register and the cashier's name, read together. */
  findSaleContext(tx: Db, storeId: string, registerId: string, userId: string) {
    return Promise.all([
      tx.store.findUniqueOrThrow({ where: { id: storeId } }),
      tx.register.findUniqueOrThrow({ where: { id: registerId } }),
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } }),
    ]);
  }

  async findDisabledPaymentMethods(tx: Db): Promise<PaymentMethod[]> {
    return (await tx.paymentMethodSetting.findMany({ where: { enabled: false }, select: { method: true } })).map((m) => m.method);
  }

  findCustomer(tx: Db, id: string) {
    return tx.customer.findUnique({ where: { id } });
  }

  /** Takes the store's next sale number (row-locked until commit, so numbers have no gaps). Raw SQL: orgId is explicit. */
  async nextSaleSeq(tx: Db, orgId: string, storeId: string): Promise<number> {
    const [{ seq }] = await tx.$queryRaw<{ seq: number }[]>`
      UPDATE "StoreSequence" SET "nextSaleNo" = "nextSaleNo" + 1
      WHERE "storeId" = ${storeId}::uuid AND "organizationId" = ${orgId}::uuid
      RETURNING "nextSaleNo" - 1 AS seq`;
    return seq;
  }

  createSale(tx: Db, data: Prisma.SaleUncheckedCreateInput): Promise<Sale> {
    return tx.sale.create({ data });
  }

  createItems(tx: Db, data: Prisma.SaleItemCreateManyInput[]) {
    return tx.saleItem.createMany({ data });
  }

  createPayments(tx: Db, data: Prisma.PaymentCreateManyInput[]) {
    return tx.payment.createMany({ data });
  }

  findById(id: string): Promise<SaleRow | null> {
    return this.db.sale.findUnique({ where: { id }, include: saleInclude });
  }

  async storeExists(id: string): Promise<boolean> {
    return !!(await this.db.store.findUnique({ where: { id }, select: { id: true } }));
  }

  findPage(where: Prisma.SaleWhereInput, page: { skip: number; take: number }): Promise<[SaleRow[], number]> {
    return Promise.all([
      this.db.sale.findMany({ where, include: saleInclude, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...page }),
      this.db.sale.count({ where }),
    ]);
  }

  /** The 5 latest payments with this reference, case-insensitive. */
  findPaymentsByReference(reference: string) {
    return this.db.payment.findMany({
      where: { reference: { equals: reference, mode: 'insensitive' } },
      include: { sale: { select: { id: true, number: true, createdAt: true, storeId: true, cashierId: true } } },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
  }
}
