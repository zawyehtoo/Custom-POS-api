import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Paginated } from '@zawyehtoo/shared';
import { AuditService } from '../../common/audit.service';
import { assertCan, auth, storeFilter } from '../../common/context';
import { AppError, notFound } from '../../common/errors';
import { isUniqueViolation } from '../../common/idempotency';
import { pageArgs, paginated } from '../../common/pagination';
import type { Db } from '../../common/prisma';
import {
  money,
  toCashMovementDto,
  toSessionDto,
  toSessionRowDto,
  type CashMovementDto,
  type CashMovementInputDto,
  type CloseSessionDto,
  type ClosedSessionDto,
  type ForceCloseSessionDto,
  type OpenSessionDto,
  type SessionDto,
  type SessionRowDto,
  type SessionsQueryDto,
  type SessionSummary,
} from './sessions.dto';
import { SessionsRepository } from './sessions.repository';

@Injectable()
export class SessionsService {
  constructor(
    private readonly sessions: SessionsRepository,
    private readonly audit: AuditService,
  ) {}

  /** 200 with the caller's session when they already have this register open (idempotent, BR-019). */
  async open(registerId: string, input: OpenSessionDto, retried = false): Promise<{ session: SessionDto; created: boolean }> {
    const register = await this.sessions.findRegister(registerId);
    if (!register) throw notFound('Register');
    assertCan('register.open', register.storeId);
    if (register.status !== 'ACTIVE' || register.store.status !== 'ACTIVE') {
      throw new AppError('VALIDATION_ERROR', 'This register is archived', [{ path: 'registerId', message: 'This register is archived' }]);
    }
    const { userId, orgId } = auth();
    const mine = await this.sessions.findOpenByUser(userId);
    if (mine?.registerId === register.id) return { session: toSessionDto(mine), created: false };
    if (mine) {
      throw new AppError('USER_HAS_OPEN_SESSION', `You already have ${mine.register.name} open. Close it first.`, {
        sessionId: mine.id,
        registerName: mine.register.name,
      });
    }
    const theirs = await this.sessions.findOpenOnRegister(register.id);
    if (theirs) {
      throw new AppError('REGISTER_IN_USE', `${register.name} is in use by ${theirs.openedBy.name}`, {
        openedBy: theirs.openedBy,
        openedAt: theirs.openedAt.toISOString(),
      });
    }
    try {
      const session = await this.sessions.transaction(async (tx) => {
        const created = await this.sessions.create(tx, {
          organizationId: orgId,
          storeId: register.storeId,
          registerId: register.id,
          openedById: userId,
          openingCash: input.openingCash,
        });
        await this.audit.record(tx, {
          action: 'session.opened',
          resourceType: 'RegisterSession',
          resourceId: created.id,
          storeId: created.storeId,
          after: { register: register.name, openingCash: input.openingCash },
        });
        return created;
      });
      return { session: toSessionDto(session), created: true };
    } catch (e) {
      // Lost a race on the one-open-session indexes (BR-024): the checks above now see the winner.
      if (!retried && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return this.open(registerId, input, true);
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError('USER_HAS_OPEN_SESSION', 'You already have a register open', {});
      }
      throw e;
    }
  }

  async current(): Promise<{ session: SessionDto | null }> {
    const s = await this.sessions.findOpenByUser(auth().userId);
    return { session: s ? toSessionDto(s) : null };
  }

  async cashMovement(sessionId: string, key: string, input: CashMovementInputDto): Promise<{ movement: CashMovementDto; created: boolean }> {
    const { orgId, userId } = auth();
    // A retry with the same key returns the movement it created; another request with that key is refused.
    const replay = async () => {
      const prior = await this.sessions.findCashMovementByKey(orgId, key);
      if (!prior) return null;
      const same = prior.sessionId === sessionId && prior.type === input.type && prior.amount.equals(input.amount) && prior.reason === input.reason;
      if (!same) throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different cash movement');
      return { movement: toCashMovementDto(prior), created: false };
    };
    const earlier = await replay();
    if (earlier) return earlier;
    try {
      const movement = await this.sessions.transaction(async (tx) => {
        const session = await this.sessions.lock(tx, orgId, sessionId);
        assertCan('cash.movement', session.storeId);
        if (session.openedById !== userId) throw new AppError('SESSION_NOT_OWNED', 'This isn’t your register session');
        if (session.status !== 'OPEN') throw new AppError('SESSION_NOT_OPEN', 'This register session is closed');
        const created = await this.sessions.createCashMovement(tx, {
          organizationId: orgId,
          sessionId,
          type: input.type,
          amount: input.amount,
          reason: input.reason,
          idempotencyKey: key,
          createdById: userId,
        });
        await this.audit.record(tx, {
          action: input.type === 'PAID_IN' ? 'cash.paid_in' : 'cash.paid_out',
          resourceType: 'CashMovement',
          resourceId: created.id,
          storeId: session.storeId,
          after: { sessionId, amount: input.amount, reason: input.reason },
        });
        return created;
      });
      return { movement: toCashMovementDto(movement), created: true };
    } catch (e) {
      if (isUniqueViolation(e, 'idempotencyKey')) return (await replay())!;
      throw e;
    }
  }

  /** Blind close by the session's owner, or a manager's force close. Closing a closed session returns it unchanged. */
  async close(sessionId: string, input: CloseSessionDto | ForceCloseSessionDto, force: boolean): Promise<ClosedSessionDto> {
    const { orgId, userId } = auth();
    await this.sessions.transaction(async (tx) => {
      const session = await this.sessions.lock(tx, orgId, sessionId);
      assertCan(force ? 'register.force_close' : 'register.close', session.storeId);
      if (session.status === 'CLOSED') return;
      if (!force && session.openedById !== userId) throw new AppError('SESSION_NOT_OWNED', 'Only the cashier who opened this session can close it');
      const summary = await this.summary(sessionId, input.countedCash, tx);
      await this.sessions.close(tx, sessionId, {
        status: 'CLOSED',
        closedById: userId,
        closedAt: new Date(),
        countedCash: summary.countedCash,
        expectedCash: summary.expectedCash,
        difference: summary.difference,
        forceClosed: force,
        closeNote: input.note ?? null,
      });
      await this.audit.record(tx, {
        action: force ? 'session.force_closed' : 'session.closed',
        resourceType: 'RegisterSession',
        resourceId: sessionId,
        storeId: session.storeId,
        after: { ...summary, note: input.note ?? null },
      });
    });
    return this.closed(sessionId);
  }

  async list(q: SessionsQueryDto): Promise<Paginated<SessionRowDto>> {
    if (q.storeId) {
      if (!(await this.sessions.storeExists(q.storeId))) throw notFound('Store');
      assertCan('register.view_history', q.storeId);
    }
    const where: Prisma.RegisterSessionWhereInput = {
      storeId: q.storeId ?? storeFilter('register.view_history'),
      registerId: q.registerId,
      openedById: q.userId,
      status: q.status,
      openedAt: { gte: q.from, lt: q.to },
    };
    const [rows, total] = await this.sessions.findPage(where, pageArgs(q));
    return paginated(rows.map(toSessionRowDto), total, q);
  }

  /** Admin view: the summary appears once the session is closed. */
  async get(sessionId: string): Promise<SessionDto | ClosedSessionDto> {
    const s = await this.sessions.findById(sessionId);
    if (!s) throw notFound('Session');
    assertCan('register.view_history', s.storeId);
    return s.status === 'CLOSED' ? this.closed(sessionId) : toSessionDto(s);
  }

  /** PRD §5.5: expected = opening + cash applied to sales + paid in − paid out. */
  private async summary(sessionId: string, countedCash: string, db?: Db): Promise<SessionSummary> {
    const { openingCash, byMethod, movements, salesCount } = await this.sessions.summaryTotals(sessionId, db);
    const cashSales = byMethod.find((m) => m.method === 'CASH')?._sum.amount ?? new Prisma.Decimal(0);
    const paidIn = movements.find((m) => m.type === 'PAID_IN')?._sum.amount ?? new Prisma.Decimal(0);
    const paidOut = movements.find((m) => m.type === 'PAID_OUT')?._sum.amount ?? new Prisma.Decimal(0);
    const expected = openingCash.add(cashSales).add(paidIn).sub(paidOut);
    return {
      openingCash: openingCash.toString(),
      cashSales: cashSales.toString(),
      paidIn: paidIn.toString(),
      paidOut: paidOut.toString(),
      expectedCash: expected.toString(),
      countedCash: new Prisma.Decimal(countedCash).toString(),
      difference: new Prisma.Decimal(countedCash).sub(expected).toString(),
      salesCount,
      totalsByMethod: byMethod.map((m) => ({ method: m.method, amount: money(m._sum.amount) })),
    };
  }

  private async closed(sessionId: string): Promise<ClosedSessionDto> {
    const s = await this.sessions.findClosed(sessionId);
    const summary = await this.summary(sessionId, s.countedCash!.toString());
    return {
      ...toSessionDto(s),
      closedAt: s.closedAt!.toISOString(),
      closedBy: s.closedBy!,
      forceClosed: s.forceClosed,
      note: s.closeNote,
      // Stored at close time; recomputing gives the same numbers because closed sessions take no sales.
      summary: { ...summary, expectedCash: s.expectedCash!.toString(), difference: s.difference!.toString() },
      cashMovements: s.cashMovements.map(toCashMovementDto),
    };
  }
}
