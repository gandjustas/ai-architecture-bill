import express, { Express, Router } from 'express';
import { errorHandler } from './shared/http/http';

export interface AppRouters {
  users: Router;
  catalog: Router;
  orders: Router;
  payments: Router;
}

/** Собирает Express-приложение из готовых роутеров контекстов. Бизнес-логики здесь нет. */
export function createApp(routers: AppRouters): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/auth', routers.users);
  app.use('/products', routers.catalog);
  app.use('/payments', routers.payments);
  app.use('/', routers.orders); // /cart/*, /orders/*

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });
  app.use(errorHandler());
  return app;
}
