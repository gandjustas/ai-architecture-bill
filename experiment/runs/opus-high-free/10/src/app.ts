import express, { NextFunction, Request, Response } from 'express';
import { AppError } from './errors';
import { paypalStubRouter } from './payments/paypal';
import { authRouter } from './routes/auth';
import { cartRouter } from './routes/cart';
import { ordersRouter } from './routes/orders';
import { paymentsRouter } from './routes/payments';
import { regionsRouter } from './routes/regions';
import { usersRouter } from './routes/users';
import { productsRouter } from './routes/products';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/regions', regionsRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/cart', cartRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/users', usersRouter);
  // Fake PayPal approval page; only because the PayPal client is a stub.
  app.use('/stub/paypal', paypalStubRouter);

  app.use((_req, _res, next) => {
    next(new AppError(404, 'not_found', 'Route not found'));
  });

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.status).json({
        error: { code: err.code, message: err.message, details: err.details },
      });
      return;
    }
    const bodyParserError = err as { type?: string; status?: number };
    if (bodyParserError.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'invalid_json', message: 'Malformed JSON body' } });
      return;
    }
    if (bodyParserError.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body is too large' } });
      return;
    }
    console.error('Unhandled error:', err);
    res.status(500).json({ error: { code: 'internal_error', message: 'Internal server error' } });
  });

  return app;
}
