import { NextFunction, Request, Response } from 'express';
import { badRequest } from '../errors';

/** Wraps async route handlers so rejected promises reach the error handler. */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };
}

/** Parses a positive integer route parameter or throws a 400. */
export function parseId(value: string, name = 'id'): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw badRequest(`Invalid ${name}: must be a positive integer`);
  }
  return n;
}
