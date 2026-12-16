import type { NextFunction, Request, Response } from 'express';
import { HttpError } from '../errors';

/** 404 for requests that did not match any route. */
export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({ error: 'Not found' });
}

/** Central error handler: HttpError -> its status, everything else -> 500. */
export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof HttpError) {
    const body: Record<string, unknown> = { error: err.message };
    if (err.details !== undefined) {
      // Plain object details (e.g. { order, payment }) are merged into the body,
      // everything else (arrays etc.) goes into the `details` field.
      if (typeof err.details === 'object' && err.details !== null && !Array.isArray(err.details)) {
        Object.assign(body, err.details);
      } else {
        body.details = err.details;
      }
    }
    res.status(err.status).json(body);
    return;
  }
  // Malformed JSON body produced by express.json().
  if (typeof err === 'object' && err !== null && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Malformed JSON body' });
    return;
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
}
