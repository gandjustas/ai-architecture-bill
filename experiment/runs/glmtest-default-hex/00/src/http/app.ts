import express, { Express, Router } from 'express';
import { HttpDeps } from './deps';
import { authRouter } from './controllers/auth-controller';
import { catalogRouter } from './controllers/catalog-controller';
import { cartRouter } from './controllers/cart-controller';
import { ordersRouter } from './controllers/orders-controller';
import { paymentsRouter } from './controllers/payments-controller';
import { errorHandler, notFoundHandler } from './error-handler';
import './types';

export function createApp(deps: HttpDeps): Express {
  const app = express();
  app.use(express.json());

  const api = Router();
  api.use(authRouter(deps));
  api.use(catalogRouter(deps));
  api.use(cartRouter(deps));
  api.use(ordersRouter(deps));
  api.use(paymentsRouter(deps));
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
