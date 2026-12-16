import { NextFunction, Request, Response } from 'express';

/**
 * Обёртка для async-обработчиков Express 4: пробрасывает отклонённый промис
 * в центральный обработчик ошибок.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}
