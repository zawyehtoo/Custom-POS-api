import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { User } from '@prisma/client';
import { normalizeMyanmarPhone } from '@zawyehtoo/shared';
import { config } from '../../config';
import { AccessService, RolesService } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { context } from '../../common/context';
import { AppError } from '../../common/errors';
import { hashPassword, newToken, sha256, verifyPassword } from '../../common/passwords';
import { toMeDto, type Me, type RegisterDto, type Session } from './auth.dto';
import { AuthRepository } from './auth.repository';
import { MailerService } from './mailer.service';

/** Wrong passwords from one client IP before that IP is locked out of the account. */
const MAX_FAILED_LOGINS = 5;
/** Account-wide safety net (DB counter) against guessing spread over many IPs. */
const MAX_ACCOUNT_FAILED_LOGINS = 50;
const LOCK_MINUTES = 15;
const RESET_TOKEN_MINUTES = 30;
/** A rotated refresh token may be presented again this soon without counting as theft (parallel tabs). */
const REFRESH_REUSE_GRACE_MS = 30_000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');
  private readonly dummyHash = hashPassword('timing-equaliser');
  // ponytail: per-process lockout map keyed `${userId}:${ip}`; with more than one API instance each
  // keeps its own count, so move it to the DB or Redis when running more than one instance.
  private readonly ipFailures = new Map<string, { count: number; lockedUntil: number }>();

  constructor(
    private readonly repo: AuthRepository,
    private readonly jwt: JwtService,
    private readonly access: AccessService,
    private readonly roles: RolesService,
    private readonly audit: AuditService,
    private readonly mailer: MailerService,
  ) {}

  // ─── Signup ───────────────────────────────────────────

  async register(input: RegisterDto): Promise<{ session: Session; me: Me }> {
    if (await this.repo.findUser({ email: input.email })) {
      throw new AppError('DUPLICATE', 'An account with this email already exists', { field: 'email' });
    }
    if (await this.repo.findOrganizationBySlug(input.organizationSlug)) {
      throw new AppError('DUPLICATE', 'This business code is taken', { field: 'organizationSlug' });
    }
    const owner = await this.roles.byKey('OWNER');
    const passwordHash = await hashPassword(input.password);

    const { userId, orgId } = await this.repo.transaction(async (tx) => {
      const { org, user, store } = await this.repo.createOrganization(tx, {
        organizationName: input.organizationName,
        organizationSlug: input.organizationSlug,
        ownerName: input.ownerName,
        email: input.email,
        passwordHash,
        ownerRoleId: owner.id,
        firstStore: input.firstStore,
      });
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
      await this.audit.record(this.repo.db, {
        action: 'auth.login_failed',
        resourceType: 'User',
        after: { identifier },
      });
      throw invalidCredentials();
    }

    const membership = await this.repo.findFirstActiveMembership(user.id);
    const orgId = membership?.organizationId ?? null;

    // A lock answers exactly like a wrong password (no account enumeration); the hash still runs so
    // timing matches, and a correct password is still refused while locked.
    const key = `${user.id}:${context().ip ?? ''}`;
    const now = Date.now();
    const ipEntry = this.ipFailures.get(key);
    const locked = (user.lockedUntil && user.lockedUntil.getTime() > now) || (ipEntry && ipEntry.lockedUntil > now);
    const passwordOk = await verifyPassword(password, user.passwordHash);

    if (locked || !passwordOk) {
      let lock = false;
      if (!locked) {
        lock = this.countIpFailure(key, now);
        // Atomic increment: parallel wrong guesses must all count toward the lock.
        const { failedLoginCount } = await this.repo.updateUser(user.id, { failedLoginCount: { increment: 1 } });
        if (failedLoginCount >= MAX_ACCOUNT_FAILED_LOGINS) {
          lock = true;
          await this.repo.updateUser(user.id, {
            failedLoginCount: 0,
            lockedUntil: new Date(now + LOCK_MINUTES * 60_000),
          });
        }
      }
      await this.audit.record(this.repo.db, {
        organizationId: orgId,
        actorId: user.id,
        action: lock ? 'auth.locked' : 'auth.login_failed',
        resourceType: 'User',
        resourceId: user.id,
        after: locked ? { locked: true } : undefined,
      });
      throw invalidCredentials();
    }

    // Deactivated members and suspended organizations can't sign in (PRD §5.1).
    if (!orgId) throw invalidCredentials();

    this.ipFailures.delete(key);
    if (user.failedLoginCount || user.lockedUntil) {
      await this.repo.updateUser(user.id, { failedLoginCount: 0, lockedUntil: null });
    }
    await this.audit.record(this.repo.db, {
      organizationId: orgId,
      actorId: user.id,
      action: 'auth.login',
      resourceType: 'User',
      resourceId: user.id,
    });
    return { session: await this.createSession(user.id, orgId), me: await this.me(user.id, orgId) };
  }

  /** Counts a wrong password for this account+IP; true when it locks. Synchronous, so parallel guesses all count. */
  private countIpFailure(key: string, now: number): boolean {
    if (this.ipFailures.size > 10_000) {
      for (const [k, v] of this.ipFailures) if (v.lockedUntil <= now) this.ipFailures.delete(k);
    }
    const entry = this.ipFailures.get(key) ?? { count: 0, lockedUntil: 0 };
    entry.count += 1;
    const lock = entry.count >= MAX_FAILED_LOGINS;
    if (lock) Object.assign(entry, { count: 0, lockedUntil: now + LOCK_MINUTES * 60_000 });
    this.ipFailures.set(key, entry);
    return lock;
  }

  private findByIdentifier(raw: string): Promise<User | null> {
    const identifier = raw.trim();
    if (identifier.includes('@')) {
      return this.repo.findUser({ email: identifier.toLowerCase() });
    }
    if (/^\+?\d[\d\s-]{6,}$/.test(identifier)) {
      return this.repo.findUser({ phone: normalizeMyanmarPhone(identifier) });
    }
    return this.repo.findUser({ username: identifier.toLowerCase() });
  }

  // ─── Tokens ───────────────────────────────────────────

  private async createSession(userId: string, orgId: string, id?: string): Promise<Session> {
    const { token, hash } = newToken();
    const refreshExpires = new Date(Date.now() + config.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
    await this.repo.createRefreshToken({ id, userId, organizationId: orgId, tokenHash: hash, expiresAt: refreshExpires });
    return {
      accessToken: await this.jwt.signAsync({ sub: userId, org: orgId }),
      expiresIn: config.ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: token,
      refreshExpires,
    };
  }

  /**
   * Rotates the refresh token; the claim is atomic, so parallel refreshes can't both rotate it.
   * Inside the grace window a rotated token may mint exactly one more session (a parallel tab);
   * beyond that it's refused, and reuse after the window revokes every session of the user.
   */
  async refresh(refreshToken: string | undefined): Promise<Session> {
    if (!refreshToken) throw sessionExpired();
    const stored = await this.repo.findRefreshToken(sha256(refreshToken));
    if (!stored || stored.expiresAt < new Date()) throw sessionExpired();
    const { id, userId, organizationId } = stored;
    if (!(await this.access.load(userId, organizationId))) throw sessionExpired();

    const replacementId = randomUUID();
    if (await this.repo.claimForRotation(id, replacementId)) {
      return this.createSession(userId, organizationId, replacementId);
    }
    const graceStart = new Date(Date.now() - REFRESH_REUSE_GRACE_MS);
    if (await this.repo.claimGraceSession(id, graceStart)) {
      return this.createSession(userId, organizationId);
    }
    // Revoked by logout, rotated before the window, or its one grace session already taken.
    const now = await this.repo.findRefreshToken(stored.tokenHash);
    const inGrace = now?.replacedById && now.revokedAt && now.revokedAt > graceStart;
    if (!inGrace) await this.revokeAll(userId);
    throw sessionExpired();
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    await this.repo.transaction(async (tx) => {
      const session = await this.repo.revokeRefreshToken(tx, sha256(refreshToken));
      if (!session) return; // already signed out
      await this.audit.record(tx, {
        organizationId: session.organizationId,
        actorId: session.userId,
        action: 'auth.logout',
        resourceType: 'User',
        resourceId: session.userId,
      });
    });
  }

  async revokeAll(userId: string, exceptToken?: string): Promise<void> {
    await this.repo.revokeAllRefreshTokens(userId, exceptToken ? sha256(exceptToken) : undefined);
  }

  // ─── Passwords ────────────────────────────────────────

  async requestPasswordReset(email: string): Promise<void> {
    const user = await this.repo.findUserWithActiveMembership(email);
    if (!user || user.memberships.length === 0) return; // never reveal whether the account exists

    const { token, hash } = newToken();
    await this.repo.createPasswordResetToken({
      userId: user.id,
      tokenHash: hash,
      expiresAt: new Date(Date.now() + RESET_TOKEN_MINUTES * 60_000),
    });
    const link = `${config.APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
    try {
      await this.mailer.send(
        user.email!,
        'Reset your RetailPOS password',
        `Hello ${user.name},\n\nOpen this link within ${RESET_TOKEN_MINUTES} minutes to choose a new password:\n${link}\n\nIf you didn't ask for this, ignore this email.`,
      );
    } catch (e) {
      // Same answer as for an unknown address; the error never carries the link.
      this.logger.error(`Password reset email to user ${user.id} failed: ${e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error'}`);
    }
    await this.audit.record(this.repo.db, {
      organizationId: user.memberships[0].organizationId,
      actorId: user.id,
      action: 'auth.password_reset_requested',
      resourceType: 'User',
      resourceId: user.id,
    });
  }

  async confirmPasswordReset(token: string, newPassword: string): Promise<void> {
    const stored = await this.repo.findPasswordResetToken(sha256(token));
    const invalid = () =>
      new AppError('VALIDATION_ERROR', 'This reset link is invalid or has expired', [
        { path: 'token', message: 'Invalid or expired link' },
      ]);
    if (!stored || stored.usedAt || stored.expiresAt < new Date()) throw invalid();
    const passwordHash = await hashPassword(newPassword);
    if (!(await this.repo.resetPassword(stored.userId, stored.id, passwordHash))) throw invalid();
    await this.passwordChanged(stored.userId);
    await this.audit.record(this.repo.db, {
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
    const user = await this.repo.findUserOrThrow(userId!);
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
    await this.repo.updateUser(user.id, { passwordHash: await hashPassword(newPassword), mustChangePassword: false });
    await this.passwordChanged(user.id, currentRefreshToken);
    await this.audit.record(this.repo.db, {
      action: 'auth.password_changed',
      resourceType: 'User',
      resourceId: user.id,
    });
  }

  /** After any password change: end other sessions and void outstanding reset links. */
  async passwordChanged(userId: string, keepRefreshToken?: string): Promise<void> {
    await this.revokeAll(userId, keepRefreshToken);
    await this.repo.invalidateResetTokens(userId);
    this.access.invalidate(userId);
  }

  // ─── /me ──────────────────────────────────────────────

  async me(userId: string, orgId: string): Promise<Me> {
    const access = await this.access.load(userId, orgId);
    if (!access) throw sessionExpired();
    const [user, org] = await Promise.all([this.repo.findUserOrThrow(userId), this.repo.findOrganizationOrThrow(orgId)]);

    const scopes = Object.values(access.permissions);
    const allStores = scopes.includes('ALL');
    const storeIds = [...new Set(scopes.flatMap((s) => (s === 'ALL' ? [] : s)))];
    const stores = await this.repo.findActiveStores(orgId, allStores ? 'ALL' : storeIds);

    return toMeDto(user, org, stores, access.permissions);
  }
}

const invalidCredentials = () =>
  new AppError('INVALID_CREDENTIALS', 'Incorrect login or password');
const sessionExpired = () =>
  new AppError('UNAUTHENTICATED', 'Session expired. Please sign in again.');
