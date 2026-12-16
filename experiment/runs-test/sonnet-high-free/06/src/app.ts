import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { Pool } from 'pg';
import { createTokenService } from './auth.js';
import type { TokenService } from './auth.js';
import { HttpError } from './errors.js';
import { StubPayPalClient, StubPaymentGateway } from './gateway.js';
import type { PayPalClient, PaymentGateway } from './gateway.js';
import { StubNotifier } from './notifications.js';
import type { Notifier } from './notifications.js';
import { authRouter } from './routes/auth.js';
import { cartRouter } from './routes/cart.js';
import { ordersRouter } from './routes/orders.js';
import { paymentsRouter } from './routes/payments.js';
import { productsRouter } from './routes/products.js';
import { usersRouter } from './routes/users.js';

export interface AppDeps {
  pool: Pool;
  tokens?: TokenService;
  gateway?: PaymentGateway;
  paypal?: PayPalClient;
  notifier?: Notifier;
}

export function createApp({
  pool,
  tokens = createTokenService(),
  gateway = new StubPaymentGateway(),
  paypal = new StubPayPalClient(),
  notifier = new StubNotifier(),
}: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use('/auth', authRouter(pool, tokens));
  app.use('/products', productsRouter(pool, tokens));
  app.use('/cart', cartRouter(pool, tokens));
  app.use('/payments', paymentsRouter(pool, tokens));
  app.use('/users', usersRouter(pool, tokens));
  app.use('/orders', ordersRouter(pool, tokens, { card: gateway, paypal }, notifier));

  app.use((_req, _res, next) => next(new HttpError(404, 'not_found', 'Route not found')));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({
        error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
      });
      return;
    }
    const status = (err as { status?: number; type?: string })?.status;
    if (status && status >= 400 && status < 500) {
      // body-parser errors: malformed JSON, payload too large, ...
      res.status(status).json({ error: { code: 'bad_request', message: 'Invalid request body' } });
      return;
    }
    console.error(err);
    res.status(500).json({ error: { code: 'internal_error', message: 'Internal server error' } });
  });

  return app;
}
