import { PrismaClient } from '@prisma/client';
import { PERMISSIONS, ROLES } from '@zawyehtoo/shared';

/** Idempotent: safe to run on every deploy. Roles and permissions come from @zawyehtoo/shared. */
export async function seed(prisma: PrismaClient): Promise<void> {
  for (const key of PERMISSIONS) {
    await prisma.permission.upsert({ where: { key }, update: {}, create: { key, description: key } });
  }
  for (const def of ROLES) {
    const role = await prisma.role.upsert({
      where: { key: def.key },
      update: { name: def.name, description: def.description, storeScoped: def.storeScoped },
      create: { key: def.key, name: def.name, description: def.description, storeScoped: def.storeScoped },
    });
    await prisma.rolePermission.deleteMany({
      where: { roleId: role.id, permissionKey: { notIn: [...def.permissions] } },
    });
    await prisma.rolePermission.createMany({
      data: def.permissions.map((permissionKey) => ({ roleId: role.id, permissionKey })),
      skipDuplicates: true,
    });
  }
}

if (require.main === module) {
  const prisma = new PrismaClient();
  seed(prisma)
    .then(() => console.log('Seeded roles and permissions'))
    .finally(() => prisma.$disconnect());
}
