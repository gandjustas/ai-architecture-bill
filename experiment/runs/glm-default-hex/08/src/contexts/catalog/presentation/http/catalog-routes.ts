import { RequestHandler, Router } from 'express';
import { asyncHandler } from '../../../../shared/presentation/http/async-handler';
import { ProductsController } from './products-controller';

export function buildCatalogRoutes(deps: {
  controller: ProductsController;
  requireAuth: RequestHandler;
  requireAdmin: RequestHandler;
}): Router {
  const router = Router();
  router.get('/products', asyncHandler(deps.controller.list));
  router.get('/products/:id', asyncHandler(deps.controller.get));
  router.post('/products', deps.requireAuth, deps.requireAdmin, asyncHandler(deps.controller.create));
  return router;
}
