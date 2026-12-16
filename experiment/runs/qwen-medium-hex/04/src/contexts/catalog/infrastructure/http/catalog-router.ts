import { RequestHandler, Router } from 'express';
import { parseCurrency } from '../../../../shared/domain/money';
import { asyncHandler } from '../../../../shared/infrastructure/http/async-handler';
import {
  readBody,
  readNonNegativeInt,
  readPositiveInt,
  readString,
} from '../../../../shared/infrastructure/http/body';
import { CreateProduct } from '../../application/use-cases/create-product';
import { GetProduct } from '../../application/use-cases/get-product';
import { ListProducts } from '../../application/use-cases/list-products';
import { RestockProduct } from '../../application/use-cases/restock-product';

export interface CatalogRouterDeps {
  listProducts: ListProducts;
  getProduct: GetProduct;
  createProduct: CreateProduct;
  restockProduct: RestockProduct;
  requireAuth: RequestHandler;
  requireAdmin: RequestHandler;
}

export function catalogRouter(deps: CatalogRouterDeps): Router {
  const router = Router();

  router.get(
    '/products',
    asyncHandler(async (_req, res) => {
      res.json(await deps.listProducts.execute());
    })
  );

  router.get(
    '/products/:id',
    asyncHandler(async (req, res) => {
      res.json(await deps.getProduct.execute(req.params.id));
    })
  );

  router.post(
    '/products',
    deps.requireAuth,
    deps.requireAdmin,
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      const product = await deps.createProduct.execute({
        name: readString(body, 'name'),
        priceKopecks: readNonNegativeInt(body, 'priceKopecks'),
        currency: parseCurrency(readString(body, 'currency')),
        stock: readNonNegativeInt(body, 'stock'),
      });
      res.status(201).json(product);
    })
  );

  router.post(
    '/products/:id/restock',
    deps.requireAuth,
    deps.requireAdmin,
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      await deps.restockProduct.execute({
        productId: req.params.id,
        quantity: readPositiveInt(body, 'quantity'),
      });
      res.status(204).end();
    })
  );

  return router;
}
