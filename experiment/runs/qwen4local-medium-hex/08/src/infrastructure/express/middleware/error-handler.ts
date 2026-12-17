import { Request, Response, NextFunction } from 'express';
import { AppError } from '../../../shared/errors';

/** Преобразует ошибки приложения в JSON-ответы с корректными HTTP-кодами. */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: { code: err.code, message: err.message },
    });
    return;
  }
  console.error('Необработанная ошибка:', err);
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Внутренняя ошибка сервера' },
  });
}

/** Обёртка для async-контроллеров Express 4 (проброс reject в error handler). */
export function ah(fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };
}
