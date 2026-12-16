import { NextFunction, Request, Response } from 'express';

/** Wraps an async express handler so rejections reach the error middleware. */
export function handle(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}
