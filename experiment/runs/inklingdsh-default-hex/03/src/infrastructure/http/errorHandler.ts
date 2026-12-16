import { NextFunction, Request, Response } from 'express';
import { DomainError } from '../../domain/shared/errors';

/** Central error handler: maps domain errors to HTTP responses. */
export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof DomainError) {
    res.status(err.statusCode).json({ error: err.code, message: err.message });
    return;
  }
  const status = typeof err?.statusCode === 'number' ? err.statusCode : 500;
  const message = status === 500 ? 'Internal server error' : err.message ?? 'Error';
  res.status(status).json({ error: err?.code ?? 'INTERNAL_ERROR', message });
}
