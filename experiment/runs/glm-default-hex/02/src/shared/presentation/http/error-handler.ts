import { NextFunction, Request, Response } from 'express';
import { DomainError, ErrorCode } from '../../domain/errors';

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INTERNAL: 500,
};

/**
 * Adapter: maps domain errors to HTTP responses. The rest of the application
 * never formats HTTP errors itself.
 */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof DomainError) {
    res.status(STATUS_BY_CODE[err.code]).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details ?? null,
      },
    });
    return;
  }

  const isMalformedJson =
    typeof err === 'object' &&
    err !== null &&
    (err as { type?: unknown }).type === 'entity.parse.failed';
  if (isMalformedJson) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Request body must be valid JSON', details: null },
    });
    return;
  }

  console.error('[http] unhandled error:', err);
  res.status(500).json({
    error: { code: 'INTERNAL', message: 'Internal server error', details: null },
  });
}
