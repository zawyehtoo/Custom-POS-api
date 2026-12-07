import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { notFound } from '../../common/errors';
import type { Db } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';
import { closedSessionInclude, person, sessionInclude, type CashMovementRow, type ClosedSessionRow, type SessionRow } from './sessions.dto';

export interface LockedSession {
  id: string;
  status: 'OPEN' | 'CLOSED';
  storeId: string;
  registerId: string;
  openedById: string;
}

type Page = { skip: number; take: number };

@Injectable()
export class SessionsRepository extends TenantRepository {
  /**
   * Row-locks a session until the transaction ends (Technical Plan §1.6 step 2). Checkout, cash
   * movements and closing all take this lock, so a sale can't land on a session as it closes.
   * Raw SQL bypasses the tenant extension, so organizationId is explicit. 404 when there is no such session.
   */
  async lock(tx: Db, orgId: string, sessionId: string): Promise<LockedSession> {
    const [row] = await tx.$queryRaw<LockedSession[]>`
      SELECT id, status, "storeId", "registerId", "openedById" FROM "RegisterSession"
      WHERE id = ${sessionId}::uuid AND "organizationId" = ${orgId}::uuid
      FOR UPDATE`;
    if (!row) throw notFound('Session');
    return row;
  }

  findRegister(id: string) {
    return this.db.register.findUnique({ where: { id }, include: { store: { select: { status: true } } } });
  }

  async storeExists(id: string): Promise<boolean> {
    return !!(await this.db.store.findUnique({ where: { id }, select: { id: true } }));
  }

  findOpenByUser(userId: string): Promise<SessionRow | null> {
    return this.db.registerSession.findFirst({ where: { openedById: userId, status: 'OPEN' }, include: sessionInclude });
  }

  findOpenOnRegister(registerId: string) {
    return this.db.registerSession.findFirst({ where: { registerId, status: 'OPEN' }, include: { openedBy: person } });
  }

  findById(id: string): Promise<SessionRow | null> {
    return this.db.registerSession.findUnique({ where: { id }, include: sessionInclude });
  }

  findClosed(id: string): Promise<ClosedSessionRow> {
    return this.db.registerSession.findUniqueOrThrow({ where: { id }, include: closedSessionInclude });
  }

  findPage(where: Prisma.RegisterSessionWhereInput, page: Page): Promise<[SessionRow[], number]> {
    return Promise.all([
      this.db.registerSession.findMany({ where, include: sessionInclude, orderBy: [{ openedAt: 'desc' }, { id: 'desc' }], ...page }),
      this.db.registerSession.count({ where }),
    ]);
  }

  create(tx: Db, data: Prisma.RegisterSessionUncheckedCreateInput): Promise<SessionRow> {
    return tx.registerSession.create({ data, include: sessionInclude });
  }

  close(tx: Db, id: string, data: Prisma.RegisterSessionUncheckedUpdateInput) {
    return tx.registerSession.update({ where: { id }, data });
  }

  findCashMovementByKey(orgId: string, idempotencyKey: string): Promise<CashMovementRow | null> {
    return this.db.cashMovement.findUnique({
      where: { organizationId_idempotencyKey: { organizationId: orgId, idempotencyKey } },
      include: { createdBy: person },
    });
  }

  createCashMovement(tx: Db, data: Prisma.CashMovementUncheckedCreateInput): Promise<CashMovementRow> {
    return tx.cashMovement.create({ data, include: { createdBy: person } });
  }

  /** The opening cash, then payments by method, cash movements by type and the sale count. */
  async summaryTotals(sessionId: string, db: Db = this.db) {
    const session = await db.registerSession.findUniqueOrThrow({ where: { id: sessionId }, select: { openingCash: true } });
    const [byMethod, movements, salesCount] = await Promise.all([
      db.payment.groupBy({ by: ['method'], where: { sale: { sessionId } }, _sum: { amount: true }, orderBy: { method: 'asc' } }),
      db.cashMovement.groupBy({ by: ['type'], where: { sessionId }, _sum: { amount: true } }),
      db.sale.count({ where: { sessionId } }),
    ]);
    return { openingCash: session.openingCash, byMethod, movements, salesCount };
  }
}
