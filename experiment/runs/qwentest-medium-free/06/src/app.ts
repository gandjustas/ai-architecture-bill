import express from 'express';
import { errorHandler, HttpError } from './errors';
import { authRouter } from './routes/auth';
import { productsRouter } from './routes/products';
import { cartRouter } from './routes/cart';
import { ordersRouter } from './routes/orders';
import { paymentsViewRouter } from './routes/paymentsView';

export function createApp() {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use('/api/auth', authRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/cart', cartRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/payments', paymentsViewRouter);

  app.use(() => {
    throw new HttpError(404, 'not found');
  });
  app.use(errorHandler);
  return app;
}