import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Paginated } from '@zawyehtoo/shared';
import { AuditService } from '../../common/audit.service';
import { AppError } from '../../common/errors';
import { isUniqueViolation } from '../../common/idempotency';
import { pageArgs, paginated } from '../../common/pagination';
import { toCustomerDto, type CreateCustomerDto, type CustomerDto, type CustomersQueryDto } from './customers.dto';
import { CustomersRepository } from './customers.repository';

/** The POS customer picker: search and quick-create. Customer detail and history come in M5. */
@Injectable()
export class CustomersService {
  constructor(
    private readonly customers: CustomersRepository,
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

  async create(input: CreateCustomerDto): Promise<CustomerDto> {
    try {
      const customer = await this.customers.transaction(async (tx) => {
        const created = await this.customers.create(tx, { name: input.name, phone: input.phone ?? null });
        await this.audit.record(tx, { action: 'customer.created', resourceType: 'Customer', resourceId: created.id, after: { name: created.name, phone: created.phone } });
        return created;
      });
      return toCustomerDto(customer);
    } catch (e) {
      if (isUniqueViolation(e, 'phone')) throw new AppError('DUPLICATE', 'A customer with this phone number already exists', { field: 'phone' });
      throw e;
    }
  }
}
