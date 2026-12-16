import type { ErrorRequestHandler } from 'express';
import { DomainError, type DomainErrorKind } from '../../shared/domain/errors';

const STATUS_BY_KIND: Record<DomainErrorKind, number> = {
  validation: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
};

interface HttpParserError {
  status: number;
  expose: boolean;
  type?: string;
}

function isParserError(error: unknown): error is HttpParserError {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as Partial<HttpParserError>;
  return typeof candidate.status === 'number' && candidate.status >= 400 && candidate.status < 500 && candidate.expose === true;
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  if (error instanceof DomainError) {
    res.status(STATUS_BY_KIND[error.kind]).json({ error: { code: error.code, message: error.message } });
    return;
  }
  if (isParserError(error)) {
    const code = error.type === 'entity.parse.failed' ? 'MALFORMED_JSON' : 'BAD_REQUEST';
    res.status(error.status).json({ error: { code, message: 'Request body cannot be processed' } });
    return;
  }
  console.error(error);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
};
