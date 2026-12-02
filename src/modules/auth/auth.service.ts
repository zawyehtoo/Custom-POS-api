import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { User } from '@prisma/client';
import {
  normalizeMyanmarPhone,
  PAYMENT_METHODS,
  type AuthResponse,
  type Me,
  type registerSchema,
} from '@zawyehtoo/shared';
import type { z } from 'zod';
import { config } from '../../config';
import { AccessService, RolesService } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { context } from '../../common/context';
import { AppError } from '../../common/errors';
import { hashPassword, newToken, sha256, verifyPassword } from '../../common/passwords';
import { PrismaService } from '../../common/prisma';
import { MailerService } from './mailer.service';

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const RESET_TOKEN_MINUTES = 30;
/** A rotated refresh token may be presented again this soon without counting as theft (parallel tabs). */
const REFRESH_REUSE_GRACE_MS = 30_000;

export interface Session {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpires: Date;
}

@Injectable()
export class AuthService {
  private readonly dummyHash = hashPassword('timing-equaliser');

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly access: AccessService,
    private readonly roles: RolesService,
    private readonly audit: AuditService,
    private readonly mailer: MailerService,
  ) {}

  // ─── Signup ───────────────────────────────────────────

  async register(input: z.output<typeof registerSchema>): Promise<{ session: Session; me: Me }> {
    if (await this.prisma.user.findUnique({ where: { email: input.email } })) {
      throw new AppError('DUPLICATE', 'An account with this email already exists', { field: 'email' });
    }
    if (await this.prisma.organization.findUnique({ where: { slug: input.organizationSlug } })) {
      throw new AppError('DUPLICATE', 'This business code is taken', { field: 'organizationSlug' });
    }
    const owner = await this.roles.byKey('OWNER');
    const passwordHash = await hashPassword(input.password);

    const { userId, orgId } = await this.prisma.$transaction(async (tx) => {
      const org = await tx.organization.create({
        data: { name: input.organizationName, slug: input.organizationSlug },
      });
      const user = await tx.user.create({
        data: { name: input.ownerName, email: input.email, passwordHash },
      });
      await tx.organizationMember.create({ data: { organizationId: org.id, userId: user.id } });
      await tx.userRole.create({
        data: { organizationId: org.id, userId: user.id, roleId: owner.id },
      });
      await tx.paymentMethodSetting.createMany({
        data: PAYMENT_METHODS.map((method) => ({ organizationId: org.id, method })),
      });
      const store = await tx.store.create({
        data: { organizationId: org.id, code: input.firstStore.code, name: input.firstStore.name },
      });
      await tx.storeSequence.create({ data: { storeId: store.id, organizationId: org.id } });
      await this.audit.record(tx, {
        organizationId: org.id,
        actorId: user.id,
        action: 'organization.created',
        resourceType: 'Organization',
        resourceId: org.id,
        after: { name: org.name, slug: org.slug, firstStore: store.code },
      });
      return { userId: user.id, orgId: org.id };
    });

    return { session: await this.createSession(userId, orgId), me: await this.me(userId, orgId) };
  }

  // ─── Login ────────────────────────────────────────────

  async login(identifier: string, password: string): Promise<{ session: Session; me: Me }> {
    const user = await this.findByIdentifier(identifier);
    if (!user) {
      await verifyPassword(password, await this.dummyHash);
      await this.audit.record(this.prisma, {
        action: 'auth.login_failed',
        resourceType: 'User',
        after: { identifier },
      });
      throw invalidCredentials();
    }

    const membership = await this.prisma.organizationMember.findFirst({
      where: { userId: user.id, status: 'ACTIVE', organization: { status: 'ACTIVE' } },
      orderBy: { createdAt: 'asc' },
    });
    const orgId = membership?.organizationId ?? null;

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new AppError('RATE_LIMITED', `Too many failed attempts. Try again in ${LOCK_MINUTES} minutes.`);
    }

    if (!(await verifyPassword(password, user.passwordHash))) {
      const failed = user.failedLoginCount + 1;
      const lock = failed >= MAX_FAILED_LOGINS;
      await this.prisma.user.update({
        where: { id: user.id },
        data: lock
          ? { failedLoginCount: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) }
          : { failedLoginCount: failed },
      });
      await this.audit.record(this.prisma, {
        organizationId: orgId,
        actorId: user.id,
        action: lock ? 'auth.locked' : 'auth.login_failed',
        resourceType: 'User',
        resourceId: user.id,
      });
      throw invalidCredentials();
    }

    // Deactivated members and suspended organizations can't sign in (PRD §5.1).
    if (!orgId) throw invalidCredentials();

    if (user.failedLoginCount || user.lockedUntil) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
    }
    await this.audit.record(this.prisma, {
      organizationId: orgId,
      actorId: user.id,
      action: 'auth.login',
      resourceType: 'User',
      resourceId: user.id,
    });
    return { session: await this.createSession(user.id, orgId), me: await this.me(user.id, orgId) };
  }

  private findByIdentifier(raw: string): Promise<User | null> {
    const identifier = raw.trim();
    if (identifier.includes('@')) {
      return this.prisma.user.findUnique({ where: { email: identifier.toLowerCase() } });
    }
    if (/^\+?\d[\d\s-]{6,}$/.test(identifier)) {
      return this.prisma.user.findUnique({ where: { phone: normalizeMyanmarPhone(identifier) } });
    }
    return this.prisma.user.findUnique({ where: { username: identifier.toLowerCase() } });
  }

  // ─── Tokens ───────────────────────────────────────────

  private async createSession(userId: string, orgId: string): Promise<Session> {
    const { token, hash } = newToken();
    const refreshExpires = new Date(Date.now() + config.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
    await this.prisma.refreshToken.create({
      data: { userId, organizationId: orgId, tokenHash: hash, expiresAt: refreshExpires },
    });
    return {
      accessToken: await this.jwt.signAsync({ sub: userId, org: orgId }),
      expiresIn: config.ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: token,
      refreshExpires,
    };
  }

  /** Rotates the refresh token. Reuse of an already-rotated token revokes every session of the user. */
  async refresh(refreshToken: string | undefined): Promise<Session> {
    if (!refreshToken) throw sessionExpired();
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(refreshToken) },
    });
    if (!stored || stored.expiresAt < new Date()) throw sessionExpired();

    if (stored.revokedAt) {
      const withinGrace =
        stored.replacedById && Date.now() - stored.revokedAt.getTime() < REFRESH_REUSE_GRACE_MS;
      if (!withinGrace) {
        await this.revokeAll(stored.userId);
        throw sessionExpired();
      }
    }

    if (!(await this.access.load(stored.userId, stored.organizationId))) {
      throw sessionExpired();
    }
    const session = await this.createSession(stored.userId, stored.organizationId);
    if (!stored.revokedAt) {
      const replacement = await this.prisma.refreshToken.findUniqueOrThrow({
        where: { tokenHash: sha256(session.refreshToken) },
      });
      await this.prisma.refreshToken.update({
        where: { id: stored.id },
        data: { revokedAt: new Date(), replacedById: replacement.id },
      });
    }
    return session;
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: sha256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAll(userId: string, exceptToken?: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(exceptToken ? { tokenHash: { not: sha256(exceptToken) } } : {}),
      },
      data: { revokedAt: new Date() },
    });
  }

  // ─── Passwords ────────────────────────────────────────

  async requestPasswordReset(email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: { memberships: { where: { status: 'ACTIVE' }, take: 1 } },
    });
    if (!user || user.memberships.length === 0) return; // never reveal whether the account exists

    const { token, hash } = newToken();
    await this.prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hash,
        expiresAt: new Date(Date.now() + RESET_TOKEN_MINUTES * 60_000),
      },
    });
    const link = `${config.APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
    await this.mailer.send(
      user.email!,
      'Reset your RetailPOS password',
      `Hello ${user.name},\n\nOpen this link within ${RESET_TOKEN_MINUTES} minutes to choose a new password:\n${link}\n\nIf you didn't ask for this, ignore this email.`,
    );
    await this.audit.record(this.prisma, {
      organizationId: user.memberships[0].organizationId,
      actorId: user.id,
      action: 'auth.password_reset_requested',
      resourceType: 'User',
      resourceId: user.id,
    });
  }

  async confirmPasswordReset(token: string, newPassword: string): Promise<void> {
    const stored = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: { include: { memberships: { take: 1 } } } },
    });
    if (!stored || stored.usedAt || stored.expiresAt < new Date()) {
      throw new AppError('VALIDATION_ERROR', 'This reset link is invalid or has expired', [
        { path: 'token', message: 'Invalid or expired link' },
      ]);
    }
    const passwordHash = await hashPassword(newPassword);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: stored.userId },
        data: { passwordHash, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null },
      }),
      this.prisma.passwordResetToken.update({ where: { id: stored.id }, data: { usedAt: new Date() } }),
    ]);
    await this.revokeAll(stored.userId);
    this.access.invalidate(stored.userId);
    await this.audit.record(this.prisma, {
      organizationId: stored.user.memberships[0]?.organizationId ?? null,
      actorId: stored.userId,
      action: 'auth.password_reset',
      resourceType: 'User',
      resourceId: stored.userId,
    });
  }

  async changePassword(
    currentPassword: string,
    newPassword: string,
    currentRefreshToken: string | undefined,
  ): Promise<void> {
    const { userId } = context();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      throw new AppError('VALIDATION_ERROR', 'Current password is incorrect', [
        { path: 'currentPassword', message: 'Incorrect password' },
      ]);
    }
    if (await verifyPassword(newPassword, user.passwordHash)) {
      throw new AppError('VALIDATION_ERROR', 'Choose a different password', [
        { path: 'newPassword', message: 'Must differ from the current password' },
      ]);
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(newPassword), mustChangePassword: false },
    });
    await this.revokeAll(user.id, currentRefreshToken);
    this.access.invalidate(user.id);
    await this.audit.record(this.prisma, {
      action: 'auth.password_changed',
      resourceType: 'User',
      resourceId: user.id,
    });
  }

  // ─── /me ──────────────────────────────────────────────

  async me(userId: string, orgId: string): Promise<Me> {
    const access = await this.access.load(userId, orgId);
    if (!access) throw sessionExpired();
    const [user, org] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } }),
    ]);

    const scopes = Object.values(access.permissions);
    const allStores = scopes.includes('ALL');
    const storeIds = [...new Set(scopes.flatMap((s) => (s === 'ALL' ? [] : s)))];
    const stores = await this.prisma.store.findMany({
      where: {
        organizationId: orgId,
        status: 'ACTIVE',
        ...(allStores ? {} : { id: { in: storeIds } }),
      },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, timezone: true },
    });

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        username: user.username,
        mustChangePassword: user.mustChangePassword,
      },
      organization: {
        id: org.id,
        name: org.name,
        slug: org.slug,
        currency: org.currency,
        cashRoundingIncrement: org.cashRoundingIncrement,
        allowNegativeStock: org.allowNegativeStock,
      },
      stores,
      permissions: access.permissions,
    };
  }

  toResponse({ session, me }: { session: Session; me: Me }): AuthResponse {
    return { accessToken: session.accessToken, expiresIn: session.expiresIn, me };
  }
}

const invalidCredentials = () =>
  new AppError('INVALID_CREDENTIALS', 'Incorrect login or password');
const sessionExpired = () =>
  new AppError('UNAUTHENTICATED', 'Session expired. Please sign in again.');
