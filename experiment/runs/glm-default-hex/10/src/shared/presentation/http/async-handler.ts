import { NextFunction, Request, Response } from 'express';

/**
 * Express 4 does not catch rejections of async handlers, so every controller
 * method is wrapped with this helper.
 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
