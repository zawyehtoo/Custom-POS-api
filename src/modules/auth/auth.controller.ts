import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  changePasswordSchema,
  loginSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  registerSchema,
  type AuthResponse,
  type Me,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { config } from '../../config';
import { AllowPendingPasswordChange, Public } from '../../common/access';
import { auth } from '../../common/context';
import { ZodPipe } from '../../common/zod.pipe';
import { AuthService, type Session } from './auth.service';

const REFRESH_COOKIE = 'rp_refresh';
const COOKIE_PATH = '/api/v1/auth';

function setRefreshCookie(res: Response, session: Session) {
  res.cookie(REFRESH_COOKIE, session.refreshToken, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: 'strict',
    path: COOKIE_PATH,
    expires: session.refreshExpires,
  });
}

const refreshCookie = (req: Request): string | undefined => req.cookies?.[REFRESH_COOKIE];

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @UseGuards(ThrottlerGuard)
  @Post('register')
  async register(
    @Body(new ZodPipe(registerSchema)) body: z.output<typeof registerSchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    const result = await this.auth.register(body);
    setRefreshCookie(res, result.session);
    return this.auth.toResponse(result);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @HttpCode(200)
  @Post('login')
  async login(
    @Body(new ZodPipe(loginSchema)) body: z.output<typeof loginSchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    const result = await this.auth.login(body.identifier, body.password);
    setRefreshCookie(res, result.session);
    return this.auth.toResponse(result);
  }

  @Public()
  @HttpCode(200)
  @Post('refresh')
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const session = await this.auth.refresh(refreshCookie(req));
    setRefreshCookie(res, session);
    return { accessToken: session.accessToken, expiresIn: session.expiresIn };
  }

  @Public()
  @HttpCode(204)
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(refreshCookie(req));
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @HttpCode(204)
  @Post('password-reset/request')
  async requestReset(
    @Body(new ZodPipe(passwordResetRequestSchema)) body: z.output<typeof passwordResetRequestSchema>,
  ) {
    await this.auth.requestPasswordReset(body.email);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @HttpCode(204)
  @Post('password-reset/confirm')
  async confirmReset(
    @Body(new ZodPipe(passwordResetConfirmSchema)) body: z.output<typeof passwordResetConfirmSchema>,
  ) {
    await this.auth.confirmPasswordReset(body.token, body.newPassword);
  }

  @AllowPendingPasswordChange()
  @HttpCode(204)
  @Post('change-password')
  async changePassword(
    @Body(new ZodPipe(changePasswordSchema)) body: z.output<typeof changePasswordSchema>,
    @Req() req: Request,
  ) {
    await this.auth.changePassword(body.currentPassword, body.newPassword, refreshCookie(req));
  }
}

@Controller('me')
export class MeController {
  constructor(private readonly auth: AuthService) {}

  @AllowPendingPasswordChange()
  @Get()
  me(): Promise<Me> {
    const { userId, orgId } = auth();
    return this.auth.me(userId, orgId);
  }
}
