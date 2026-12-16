import { RequestHandler, Router } from 'express';
import { asyncHandler, requireRole } from '../../../shared/http/http';
import {
  asObject,
  optionalInt,
  optionalString,
  requiredInt,
  requiredString,
  uuidParam,
} from '../../../shared/http/validation';
import { CreateProduct, GetProduct, ListProducts, UpdateProduct } from '../../application/useCases';

export interface CatalogControllerDeps {
  createProduct: CreateProduct;
  updateProduct: UpdateProduct;
  listProducts: ListProducts;
  getProduct: GetProduct;
  auth: RequestHandler;
}

/** HTTP-адаптер каталога. Просмотр публичный, изменение - только для администратора. */
export function createCatalogRouter(deps: CatalogControllerDeps): Router {
  const router = Router();
  const adminOnly = [deps.auth, requireRole('admin')];

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      res.json(await deps.listProducts.execute());
    }),
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      res.json(await deps.getProduct.execute(uuidParam(req.params.id, 'id')));
    }),
  );

  router.post(
    '/',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      const body = asObject(req.body);
      const product = await deps.createProduct.execute({
        name: requiredString(body, 'name'),
        description: optionalString(body, 'description'),
        priceKopecks: requiredInt(body, 'priceKopecks'),
        currency: requiredString(body, 'currency'),
        stock: requiredInt(body, 'stock'),
      });
      res.status(201).json(product);
    }),
  );

  router.patch(
    '/:id',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      const body = asObject(req.body);
      const product = await deps.updateProduct.execute(uuidParam(req.params.id, 'id'), {
        name: optionalString(body, 'name'),
        description: optionalString(body, 'description'),
        priceKopecks: optionalInt(body, 'priceKopecks'),
        stock: optionalInt(body, 'stock'),
      });
      res.json(product);
    }),
  );

  return router;
}
