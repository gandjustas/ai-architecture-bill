import { NextFunction, Request, Response } from 'express';
import { AppError } from '../shared/errors';

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({ error: { code: 'route_not_found', message: `no route for ${req.method} ${req.path}` } });
}

export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (error instanceof AppError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return;
  }
  const type = (error as { type?: string } | null)?.type;
  if (type === 'entity.parse.failed' || type === 'entity.too.large') {
    res.status(400).json({ error: { code: 'invalid_body', message: 'request body must be valid JSON' } });
    return;
  }
  console.error('unhandled error:', error);
  res.status(500).json({ error: { code: 'internal_error', message: 'internal server error' } });
}
