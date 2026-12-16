import { Router } from 'express';
import { asyncHandler } from '../../../platform/http/asyncHandler';
import { principalOf, requirePermission } from '../../../platform/http/auth';
import {
  bodyOf,
  optionalInteger,
  optionalString,
  pageOf,
  requireInteger,
  requireString,
  uuidParam,
} from '../../../platform/http/validation';
import type { CreateProduct, GetProduct, ListProducts, UpdateProduct } from '../../application/productUseCases';

export function createProductRouter(useCases: {
  listProducts: ListProducts;
  getProduct: GetProduct;
  createProduct: CreateProduct;
  updateProduct: UpdateProduct;
}): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.json({ items: await useCases.listProducts.execute(pageOf(req)) });
    }),
  );

  router.get(
    '/:productId',
    asyncHandler(async (req, res) => {
      res.json(await useCases.getProduct.execute(uuidParam(req, 'productId')));
    }),
  );

  router.post(
    '/',
    requirePermission('catalog.manage'),
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const product = await useCases.createProduct.execute(principalOf(res), {
        name: requireString(body, 'name'),
        description: optionalString(body, 'description'),
        priceMinor: requireInteger(body, 'priceMinor'),
        currency: requireString(body, 'currency'),
        stock: requireInteger(body, 'stock'),
      });
      res.status(201).json(product);
    }),
  );

  router.patch(
    '/:productId',
    requirePermission('catalog.manage'),
    asyncHandler(async (req, res) => {
      const productId = uuidParam(req, 'productId');
      const body = bodyOf(req);
      const product = await useCases.updateProduct.execute(principalOf(res), productId, {
        name: optionalString(body, 'name'),
        description: optionalString(body, 'description'),
        priceMinor: optionalInteger(body, 'priceMinor'),
        currency: optionalString(body, 'currency'),
        stock: optionalInteger(body, 'stock'),
      });
      res.json(product);
    }),
  );

  return router;
}
