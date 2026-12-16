import { NextFunction, Request, Response } from 'express';
import { DomainError, ErrorKind } from '../../shared/kernel/errors';
import { Principal } from '../../shared/kernel/principal';

const STATUS_BY_KIND: Record<ErrorKind, number> = {
  validation: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
};

export function principalOf(res: Response): Principal {
  return res.locals.principal as Principal;
}

/** The JSON body as a plain object (empty object when absent or not an object). */
export function bodyOf(req: Request): Record<string, unknown> {
  const body: unknown = req.body;
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

export const errorHandler = (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof DomainError) {
    res.status(STATUS_BY_KIND[error.kind]).json({ error: { code: error.code, message: error.message } });
    return;
  }
  const e = error as { type?: string; status?: number } | null;
  if (e && e.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'invalid_json', message: 'Request body is not valid JSON' } });
    return;
  }
  if (e && e.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body is too large' } });
    return;
  }
  console.error(error);
  res.status(500).json({ error: { code: 'internal_error', message: 'Internal server error' } });
};

export const notFoundHandler = (_req: Request, res: Response) => {
  res.status(404).json({ error: { code: 'route_not_found', message: 'Route not found' } });
};
