import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { AppError } from './errors';

/** The Idempotency-Key header (BR-019): 8–100 letters, digits, dash or underscore, e.g. a UUID. */
export function idempotencyKey(header: string | undefined): string {
  if (header && /^[A-Za-z0-9_-]{8,100}$/.test(header)) return header;
  throw new AppError('VALIDATION_ERROR', 'Send an Idempotency-Key header', [
    { path: 'Idempotency-Key', message: '8–100 letters, digits, dash or underscore' },
  ]);
}

/** Fingerprint of a request body, to tell a retry from a different request that reuses the key. */
export const requestHash = (body: unknown) => createHash('sha256').update(JSON.stringify(body)).digest('hex');

/** A unique-constraint failure on a constraint that includes this column. */
export const isUniqueViolation = (e: unknown, column: string) =>
  e instanceof Prisma.PrismaClientKnownRequestError &&
  e.code === 'P2002' &&
  JSON.stringify(e.meta?.target ?? '').includes(column);
