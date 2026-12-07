import { Body, Controller, Get, Headers, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { id } from '@zawyehtoo/shared';
import { RequirePermission } from '../../common/access';
import { idempotencyKey } from '../../common/idempotency';
import { ZodPipe } from '../../common/zod.pipe';
import {
  cashMovementSchema,
  closeSessionSchema,
  forceCloseSessionSchema,
  openSessionSchema,
  sessionsQuery,
  type CashMovementInputDto,
  type CloseSessionDto,
  type ForceCloseSessionDto,
  type OpenSessionDto,
  type SessionsQueryDto,
} from './sessions.dto';
import { SessionsService } from './sessions.service';

const uuid = new ZodPipe(id);
/** 201 when something was created, 200 when a retry returned what already existed. */
const status = (res: Response, created: boolean) => res.status(created ? 201 : 200);

/** Technical Plan Part 2 §7.3 (Register sessions). Store scoping and ownership are checked in the service. */
@Controller()
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @RequirePermission('register.open')
  @Post('registers/:id/sessions/open')
  async open(@Param('id', uuid) registerId: string, @Body(new ZodPipe(openSessionSchema)) body: OpenSessionDto, @Res({ passthrough: true }) res: Response) {
    const { session, created } = await this.sessions.open(registerId, body);
    status(res, created);
    return session;
  }

  @RequirePermission('register.open', 'pos.access')
  @Get('sessions/current')
  current() {
    return this.sessions.current();
  }

  @RequirePermission('register.view_history')
  @Get('sessions')
  list(@Query(new ZodPipe(sessionsQuery)) q: SessionsQueryDto) {
    return this.sessions.list(q);
  }

  @RequirePermission('register.view_history')
  @Get('sessions/:id')
  get(@Param('id', uuid) sessionId: string) {
    return this.sessions.get(sessionId);
  }

  @RequirePermission('cash.movement')
  @Post('sessions/:id/cash-movements')
  async cashMovement(
    @Param('id', uuid) sessionId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body(new ZodPipe(cashMovementSchema)) body: CashMovementInputDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { movement, created } = await this.sessions.cashMovement(sessionId, idempotencyKey(key), body);
    status(res, created);
    return movement;
  }

  @RequirePermission('register.close')
  @Post('sessions/:id/close')
  async close(@Param('id', uuid) sessionId: string, @Body(new ZodPipe(closeSessionSchema)) body: CloseSessionDto, @Res({ passthrough: true }) res: Response) {
    res.status(200);
    return this.sessions.close(sessionId, body, false);
  }

  @RequirePermission('register.force_close')
  @Post('sessions/:id/force-close')
  async forceClose(
    @Param('id', uuid) sessionId: string,
    @Body(new ZodPipe(forceCloseSessionSchema)) body: ForceCloseSessionDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.status(200);
    return this.sessions.close(sessionId, body, true);
  }
}
