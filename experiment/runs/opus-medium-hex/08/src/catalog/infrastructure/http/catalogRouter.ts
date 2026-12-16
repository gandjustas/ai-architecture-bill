import { RequestHandler, Router } from 'express';
import { actorOf, asyncHandler, requirePermission } from '../../../shared/infrastructure/http/http';
import {
  bodyOf,
  optionalInt,
  optionalMoney,
  optionalString,
  requireInt,
  requireMoney,
  requireString,
} from '../../../shared/infrastructure/http/input';
import { CreateProduct, GetProduct, ListProducts, UpdateProduct } from '../../application/useCases';

export interface CatalogHttpDeps {
  createProduct: CreateProduct;
  updateProduct: UpdateProduct;
  listProducts: ListProducts;
  getProduct: GetProduct;
  requireAuth: RequestHandler;
}

export function catalogRouter(deps: CatalogHttpDeps): Router {
  const router = Router();

  router.get(
    '/products',
    asyncHandler(async (_req, res) => {
      res.json(await deps.listProducts.execute());
    }),
  );

  router.get(
    '/products/:id',
    asyncHandler(async (req, res) => {
      res.json(await deps.getProduct.execute(req.params.id));
    }),
  );

  router.post(
    '/products',
    deps.requireAuth,
    requirePermission('catalog.manage'),
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const product = await deps.createProduct.execute(actorOf(res), {
        name: requireString(body, 'name'),
        description: optionalString(body, 'description'),
        price: requireMoney(body, 'price'),
        stock: requireInt(body, 'stock'),
      });
      res.status(201).json(product);
    }),
  );

  router.patch(
    '/products/:id',
    deps.requireAuth,
    requirePermission('catalog.manage'),
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const product = await deps.updateProduct.execute(actorOf(res), req.params.id, {
        name: optionalString(body, 'name'),
        description: optionalString(body, 'description'),
        price: optionalMoney(body, 'price'),
        stock: optionalInt(body, 'stock'),
      });
      res.json(product);
    }),
  );

  return router;
}
