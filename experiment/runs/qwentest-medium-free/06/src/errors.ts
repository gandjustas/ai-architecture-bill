import type { ErrorRequestHandler } from 'express';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err?.code === '23505') {
    res.status(409).json({ error: 'already exists' });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'internal error' });
};