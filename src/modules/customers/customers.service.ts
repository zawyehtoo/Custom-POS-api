import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Paginated, SaleDto } from '@zawyehtoo/shared';
import { AuditService } from '../../common/audit.service';
import { holdsAnywhere } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { isUniqueViolation } from '../../common/idempotency';
import { pageArgs, paginated } from '../../common/pagination';
import { SalesService } from '../sales/sales.service';
import {
  auditFields,
  toCustomerDetailDto,
  toCustomerDto,
  type CreateCustomerDto,
  type CustomerDetailDto,
  type CustomerDto,
  type CustomersQueryDto,
  type UpdateCustomerDto,
} from './customers.dto';
import { CustomersRepository } from './customers.repository';

const duplicatePhone = (e: unknown) =>
  isUniqueViolation(e, 'phone') ? new AppError('DUPLICATE', 'A customer with this phone number already exists', { field: 'phone' }) : e;

/** Customers are organization-wide and shared by every store (PRD §5.8). */
@Injectable()
export class CustomersService {
  constructor(
    private readonly customers: CustomersRepository,
    private readonly sales: SalesService,
    private readonly audit: AuditService,
  ) {}

  async list(q: CustomersQueryDto): Promise<Paginated<CustomerDto>> {
    // Phones are stored as +959…; "09 7812…" should still match, so search on the digits after 0 / 95.
    const digits = q.search?.replace(/\D/g, '').replace(/^(95|0)/, '');
    const where: Prisma.CustomerWhereInput = q.search
      ? { OR: [{ name: { contains: q.search, mode: 'insensitive' } }, ...(digits && digits.length >= 3 ? [{ phone: { contains: digits } }] : [])] }
      : {};
    const [rows, total] = await this.customers.findPage(where, pageArgs(q));
    return paginated(rows.map(toCustomerDto), total, q);
  }

  async get(id: string): Promise<CustomerDetailDto> {
    const customer = await this.findOr404(id);
    return toCustomerDetailDto(customer, await this.customers.stats(id));
  }

  /** Purchase history: the sales list for this customer, with the usual "cashiers see their own" rule. */
  async salesOf(id: string, page: { page: number; pageSize: number }): Promise<Paginated<SaleDto>> {
    await this.findOr404(id);
    if (!holdsAnywhere('sale.view')) throw new AppError('FORBIDDEN', 'You do not have permission to do this');
    return this.sales.list({ ...page, customerId: id });
  }

  async create(input: CreateCustomerDto): Promise<CustomerDto> {
    try {
      const customer = await this.customers.transaction(async (tx) => {
        const created = await this.customers.create(tx, {
          name: input.name,
          phone: input.phone ?? null,
          email: input.email ?? null,
          address: input.address ?? null,
          note: input.note ?? null,
        });
        await this.audit.record(tx, { action: 'customer.created', resourceType: 'Customer', resourceId: created.id, after: auditFields(created) });
        return created;
      });
      return toCustomerDto(customer);
    } catch (e) {
      throw duplicatePhone(e);
    }
  }

  /** Past sales keep the name and phone they were rung up with (snapshots). */
  async update(id: string, input: UpdateCustomerDto): Promise<CustomerDto> {
    const before = await this.findOr404(id);
    try {
      const after = await this.customers.transaction(async (tx) => {
        const updated = await this.customers.update(tx, id, input);
        await this.audit.record(tx, {
          action: 'customer.updated',
          resourceType: 'Customer',
          resourceId: id,
          before: auditFields(before),
          after: auditFields(updated),
        });
        return updated;
      });
      return toCustomerDto(after);
    } catch (e) {
      throw duplicatePhone(e);
    }
  }

  private async findOr404(id: string) {
    const customer = await this.customers.findById(id);
    if (!customer) throw notFound('Customer');
    return customer;
  }
}
