import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { ERROR_STATUS, type ErrorBody, type ErrorCode } from '@zawyehtoo/shared';

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Resource') => new AppError('NOT_FOUND', `${what} not found`);

/** Name of the unique field a Prisma P2002 error refers to, e.g. ["organizationId","code"] → "code". */
function duplicateField(meta: Prisma.PrismaClientKnownRequestError['meta']): string | undefined {
  const target = meta?.target;
  if (Array.isArray(target)) return target.filter((f) => f !== 'organizationId').pop();
  return typeof target === 'string' ? target : undefined;
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ErrorFilter');

  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const [code, message, details] = this.toError(e);
    const body: ErrorBody = { error: { code, message, ...(details === undefined ? {} : { details }) } };
    res.status(ERROR_STATUS[code]).json(body);
  }

  private toError(e: unknown): [ErrorCode, string, unknown?] {
    if (e instanceof AppError) return [e.code, e.message, e.details];
    if (e instanceof ThrottlerException) return ['RATE_LIMITED', 'Too many requests. Try again shortly.'];
    if (e instanceof HttpException) {
      const status = e.getStatus();
      if (status === 404) return ['NOT_FOUND', 'Not found'];
      if (status === 401) return ['UNAUTHENTICATED', 'Not signed in'];
      if (status === 403) return ['FORBIDDEN', 'Not allowed'];
      if (status === 413) return ['FILE_TOO_LARGE', 'Request too large'];
      if (status < 500) return ['VALIDATION_ERROR', e.message];
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002') {
        const field = duplicateField(e.meta);
        return ['DUPLICATE', `${field ?? 'Value'} is already in use`, { field }];
      }
      // P2025: record missing. P2003: foreign key failed, e.g. an id from another organization.
      if (e.code === 'P2025' || e.code === 'P2003') return ['NOT_FOUND', 'Not found'];
      // P2034: write conflict/deadlock. P2028: transaction API error/timeout. Safe for the client to retry.
      if (e.code === 'P2034' || e.code === 'P2028') return ['TRY_AGAIN', 'The system is busy. Try again.'];
    }
    this.logger.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
    return ['INTERNAL_ERROR', 'Something went wrong'];
  }
}
