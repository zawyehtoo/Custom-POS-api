import { Injectable } from '@nestjs/common';
import { Prisma, type Organization, type PasswordResetToken, type RefreshToken, type Store, type User } from '@prisma/client';
import { PAYMENT_METHODS } from '@zawyehtoo/shared';
import { PrismaService } from '../../common/prisma';
import { meStoreSelect, type MeStore } from './auth.dto';

type Tx = Prisma.TransactionClient;

@Injectable()
export class AuthRepository {
  // Unscoped: login, signup, refresh and password reset run before there is an organization in context.
  constructor(readonly db: PrismaService) {}

  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.$transaction(fn);
  }

  // ─── Users and organizations ──────────────────────────

  findUser(where: Prisma.UserWhereUniqueInput): Promise<User | null> {
    return this.db.user.findUnique({ where });
  }

  findUserOrThrow(id: string): Promise<User> {
    return this.db.user.findUniqueOrThrow({ where: { id } });
  }

  /** With at most one active membership. */
  findUserWithActiveMembership(email: string) {
    return this.db.user.findUnique({
      where: { email },
      include: { memberships: { where: { status: 'ACTIVE' }, take: 1 } },
    });
  }

  updateUser(id: string, data: Prisma.UserUpdateInput): Promise<User> {
    return this.db.user.update({ where: { id }, data });
  }

  findOrganizationBySlug(slug: string): Promise<Organization | null> {
    return this.db.organization.findUnique({ where: { slug } });
  }

  findOrganizationOrThrow(id: string): Promise<Organization> {
    return this.db.organization.findUniqueOrThrow({ where: { id } });
  }

  /** The user's oldest active membership in an active organization. */
  findFirstActiveMembership(userId: string) {
    return this.db.organizationMember.findFirst({
      where: { userId, status: 'ACTIVE', organization: { status: 'ACTIVE' } },
      orderBy: { createdAt: 'asc' },
    });
  }

  findActiveStores(organizationId: string, storeIds: string[] | 'ALL'): Promise<MeStore[]> {
    return this.db.store.findMany({
      where: {
        organizationId,
        status: 'ACTIVE',
        ...(storeIds === 'ALL' ? {} : { id: { in: storeIds } }),
      },
      orderBy: { code: 'asc' },
      select: meStoreSelect,
    });
  }

  /** Organization, owner, membership, owner role, payment methods, first store and its sale-number sequence. */
  async createOrganization(
    tx: Tx,
    input: {
      organizationName: string;
      organizationSlug: string;
      ownerName: string;
      email: string;
      passwordHash: string;
      ownerRoleId: string;
      firstStore: { code: string; name: string };
    },
  ): Promise<{ org: Organization; user: User; store: Store }> {
    const org = await tx.organization.create({
      data: { name: input.organizationName, slug: input.organizationSlug },
    });
    const user = await tx.user.create({
      data: { name: input.ownerName, email: input.email, passwordHash: input.passwordHash },
    });
    await tx.organizationMember.create({ data: { organizationId: org.id, userId: user.id } });
    await tx.userRole.create({
      data: { organizationId: org.id, userId: user.id, roleId: input.ownerRoleId },
    });
    await tx.paymentMethodSetting.createMany({
      data: PAYMENT_METHODS.map((method) => ({ organizationId: org.id, method })),
    });
    const store = await tx.store.create({
      data: { organizationId: org.id, code: input.firstStore.code, name: input.firstStore.name },
    });
    await tx.storeSequence.create({ data: { storeId: store.id, organizationId: org.id } });
    return { org, user, store };
  }

  // ─── Refresh tokens ───────────────────────────────────

  createRefreshToken(data: Prisma.RefreshTokenUncheckedCreateInput): Promise<RefreshToken> {
    return this.db.refreshToken.create({ data });
  }

  findRefreshToken(tokenHash: string): Promise<RefreshToken | null> {
    return this.db.refreshToken.findUnique({ where: { tokenHash } });
  }

  /** Rotates a live token: revokes it and links its replacement. False if another request got there first. */
  async claimForRotation(id: string, replacementId: string): Promise<boolean> {
    const { count } = await this.db.refreshToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date(), replacedById: replacementId },
    });
    return count === 1;
  }

  /** Takes the one extra session a token rotated after `rotatedAfter` may still mint. */
  async claimGraceSession(id: string, rotatedAfter: Date): Promise<boolean> {
    const { count } = await this.db.refreshToken.updateMany({
      where: { id, replacedById: { not: null }, revokedAt: { gt: rotatedAfter }, graceUsedAt: null },
      data: { graceUsedAt: new Date() },
    });
    return count === 1;
  }

  /** The token it revoked, or undefined if there was no live one. */
  async revokeRefreshToken(tx: Tx, tokenHash: string): Promise<RefreshToken | undefined> {
    const [revoked] = await tx.refreshToken.updateManyAndReturn({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return revoked;
  }

  /** Also spends every rotated token's grace session, so none can mint a new one afterwards. */
  async revokeAllRefreshTokens(userId: string, exceptHash?: string): Promise<void> {
    const now = new Date();
    await this.db.$transaction([
      this.db.refreshToken.updateMany({
        where: { userId, revokedAt: null, ...(exceptHash ? { tokenHash: { not: exceptHash } } : {}) },
        data: { revokedAt: now },
      }),
      this.db.refreshToken.updateMany({ where: { userId, replacedById: { not: null }, graceUsedAt: null }, data: { graceUsedAt: now } }),
    ]);
  }

  // ─── Password reset tokens ────────────────────────────

  createPasswordResetToken(data: Prisma.PasswordResetTokenUncheckedCreateInput): Promise<PasswordResetToken> {
    return this.db.passwordResetToken.create({ data });
  }

  /** With the user's first membership (for the audit entry). */
  findPasswordResetToken(tokenHash: string) {
    return this.db.passwordResetToken.findUnique({
      where: { tokenHash },
      include: { user: { include: { memberships: { take: 1 } } } },
    });
  }

  /** Uses the token and sets the new password, atomically. False if the token was already used or expired. */
  resetPassword(userId: string, tokenId: string, passwordHash: string): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const now = new Date();
      const { count } = await tx.passwordResetToken.updateMany({
        where: { id: tokenId, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (count !== 1) return false;
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null },
      });
      return true;
    });
  }

  /** Voids every unused reset link of the user (after any password change). */
  async invalidateResetTokens(userId: string): Promise<void> {
    await this.db.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
  }
}
