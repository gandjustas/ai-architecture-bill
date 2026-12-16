import express, { Express } from 'express';
import { Services } from '../composition';
import { catalogController } from '../contexts/catalog/http/catalogController';
import { cartController } from '../contexts/orders/http/cartController';
import { ordersController } from '../contexts/orders/http/ordersController';
import { paymentsController } from '../contexts/payments/http/paymentsController';
import { usersController } from '../contexts/users/http/usersController';
import { authRequired, errorHandler } from './middleware';

export function buildApp(services: Services): Express {
  const app = express();
  app.use(express.json());

  const auth = authRequired(services.users.authenticate);

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use('/api/auth', usersController(services.users.register, services.users.login));
  app.use('/api/products', catalogController(services.catalog.listProducts, services.catalog.createProduct, auth));
  app.use('/api/cart', cartController(services.orders, auth));
  app.use('/api/orders', ordersController(services.orders, auth));
  app.use('/api/orders', paymentsController(services.payments.payOrder, auth));

  app.use(errorHandler);
  return app;
}
