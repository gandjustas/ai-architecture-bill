import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Передаёт ошибки асинхронного обработчика в error-middleware Express. */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
