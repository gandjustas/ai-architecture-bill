import express from 'express';
import { config } from './config';
import { errorHandler, notFoundHandler } from './errors';
import { paypalStubRouter } from './routes/paypalStub';
import { authRouter } from './routes/auth';
import { cartRouter } from './routes/cart';
import { notificationsRouter } from './routes/notifications';
import { ordersRouter } from './routes/orders';
import { paymentsRouter } from './routes/payments';
import { productsRouter } from './routes/products';
import { usersRouter } from './routes/users';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/products', productsRouter);
  app.use('/api/cart', cartRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/users', usersRouter);

  // Имитация страницы подтверждения платежа PayPal — только для разработки и тестов.
  if (!config.isProduction) {
    app.use('/api/stub/paypal', paypalStubRouter);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
