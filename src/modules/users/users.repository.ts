import { Inject, Injectable } from '@nestjs/common';
import type { MemberStatus, Organization, Prisma, User } from '@prisma/client';
import { PrismaService, TENANT_PRISMA, type Db, type TenantPrisma } from '../../common/prisma';
import { TenantRepository } from '../../common/repository';
import { memberInclude, type Assignment, type Member } from './users.dto';

@Injectable()
export class UsersRepository extends TenantRepository {
  constructor(
    @Inject(TENANT_PRISMA) db: TenantPrisma,
    // Users and organizations are not tenant-owned: uniqueness spans every organization.
    private readonly prisma: PrismaService,
  ) {
    super(db);
  }

  findPage(where: Prisma.OrganizationMemberWhereInput, page: { skip: number; take: number }): Promise<[Member[], number]> {
    return Promise.all([
      this.db.organizationMember.findMany({ where, include: memberInclude, orderBy: { user: { name: 'asc' } }, ...page }),
      this.db.organizationMember.count({ where }),
    ]);
  }

  findMember(organizationId: string, userId: string): Promise<Member | null> {
    return this.db.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      include: memberInclude,
    });
  }

  findOrganizationOrThrow(id: string): Promise<Organization> {
    return this.prisma.organization.findUniqueOrThrow({ where: { id } });
  }

  /** Any account (in any organization) other than exceptUserId with this email, phone or username. */
  findOtherUser(field: 'email' | 'phone' | 'username', value: string, exceptUserId?: string): Promise<{ id: string } | null> {
    return this.prisma.user.findFirst({
      where: { [field]: value, id: { not: exceptUserId } },
      select: { id: true },
    });
  }

  /** Active members other than userId who hold the role. */
  countOtherActiveHolders(roleId: string, userId: string): Promise<number> {
    return this.db.userRole.count({
      where: { roleId, userId: { not: userId }, member: { status: 'ACTIVE' } },
    });
  }

  /** The user, their membership and role assignments. */
  async create(
    tx: Db,
    organizationId: string,
    data: Pick<Prisma.UserCreateInput, 'name' | 'email' | 'phone' | 'username' | 'passwordHash' | 'mustChangePassword'>,
    assignments: Assignment[],
  ): Promise<User> {
    const user = await tx.user.create({ data });
    await tx.organizationMember.create({ data: { organizationId, userId: user.id } });
    await tx.userRole.createMany({
      data: assignments.map((a) => ({ organizationId, userId: user.id, ...a })),
    });
    return user;
  }

  updateUser(tx: Db, id: string, data: Prisma.UserUpdateInput): Promise<User> {
    return tx.user.update({ where: { id }, data });
  }

  async replaceRoles(tx: Db, organizationId: string, userId: string, assignments: Assignment[]): Promise<void> {
    await tx.userRole.deleteMany({ where: { userId } });
    await tx.userRole.createMany({
      data: assignments.map((a) => ({ organizationId, userId, ...a })),
    });
  }

  async setStatus(tx: Db, organizationId: string, userId: string, status: MemberStatus): Promise<void> {
    await tx.organizationMember.update({
      where: { organizationId_userId: { organizationId, userId } },
      data: { status },
    });
  }

  /** The user's sessions in this organization. */
  async revokeRefreshTokens(tx: Db, userId: string): Promise<void> {
    await tx.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
