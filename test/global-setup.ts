import { execSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import './env';
import { seed } from '../src/seed';

/**
 * Creates the test database if it doesn't exist, applies pending migrations and seeds roles.
 * Nothing is dropped or reset: every test creates its own uniquely named organizations,
 * so leftover data from earlier runs never interferes. CI starts from an empty container.
 */
export default async function globalSetup() {
  const url = new URL(process.env.DATABASE_URL!);
  const dbName = url.pathname.slice(1);
  const admin = new PrismaClient({ datasourceUrl: Object.assign(new URL(url), { pathname: '/postgres' }).toString() });
  const exists = await admin.$queryRaw<unknown[]>`SELECT 1 FROM pg_database WHERE datname = ${dbName}`;
  if (!exists.length) await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName.replace(/"/g, '')}"`);
  await admin.$disconnect();

  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: process.env });
  const prisma = new PrismaClient();
  await seed(prisma);
  await prisma.$disconnect();
}
