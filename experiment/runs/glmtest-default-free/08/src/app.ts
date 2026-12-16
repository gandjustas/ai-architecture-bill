import express, { type Express } from 'express';
import { authRouter } from './modules/auth/routes';
import { productRouter } from './modules/products/routes';
import { cartRouter } from './modules/cart/routes';
import { orderRouter } from './modules/orders/routes';
import { notificationRouter } from './modules/notifications/routes';
import { paymentsRouter } from './modules/payments/routes';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';

export function createApp(): Express {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/products', productRouter);
  app.use('/api/cart', cartRouter);
  app.use('/api/orders', orderRouter);
  app.use('/api/notifications', notificationRouter);
  app.use('/api/payments', paymentsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
