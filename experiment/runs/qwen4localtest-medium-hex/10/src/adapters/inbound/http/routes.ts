import { Router } from 'express';
import { Container } from '../../../di/container';
import { createAuthMiddleware } from './middleware/auth';
import { createAuthRouter } from './controllers/auth-controller';
import { createCatalogRouter } from './controllers/catalog-controller';
import { createCartRouter } from './controllers/cart-controller';
import { createOrdersRouter } from './controllers/orders-controller';
import { createPaymentsRouter } from './controllers/payments-controller';
import { errorHandler } from './error-handler';

/**
 * Inbound adapter: builds the Express application from the container.
 * Controllers only call use cases; they never touch the database.
 */
export function createApiRouter(container: Container): Router {
  const router = Router();
  const auth = createAuthMiddleware(
    // Token service is an infrastructure concern; the middleware only needs
    // its verify() method, which we obtain from a tiny adapter below.
    container.tokenService,
  );

  router.use('/auth', createAuthRouter(container));

  router.use('/products', auth, createCatalogRouter(container));
  router.use('/cart', auth, createCartRouter(container));
  router.use('/orders', auth, createOrdersRouter(container));
  router.use('/payments', auth, createPaymentsRouter(container));

  return router;
}

export { errorHandler };