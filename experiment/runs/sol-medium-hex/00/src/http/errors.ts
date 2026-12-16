import type { ErrorRequestHandler } from 'express';
import { AppError } from '../shared/errors.js';
import type { ErrorCode } from '../shared/errors.js';

const statusByCode: Record<ErrorCode, number> = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYMENT_DECLINED: 402,
};

export const handleError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  if (error instanceof AppError) {
    const status = statusByCode[error.code];
    if (status === 401) {
      response.set('WWW-Authenticate', 'Bearer');
    }
    response.status(status).json({ error: { code: error.code, message: error.message } });
    return;
  }
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = error.status;
    if (status === 400 || status === 413 || status === 415) {
      response.status(status).json({ error: { code: 'INVALID_INPUT', message: 'Invalid request' } });
      return;
    }
  }
  console.error(error);
  response.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
};
