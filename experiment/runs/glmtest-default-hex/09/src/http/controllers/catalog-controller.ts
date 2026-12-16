import { Router } from 'express';
import { Product } from '../../contexts/catalog/domain/product';
import { HttpDeps } from '../deps';
import { asyncHandler, requireAuth, requirePermission } from '../middleware';

function toProductView(product: Product) {
  return {
    id: product.id,
    title: product.title,
    priceMinorUnits: product.priceMinorUnits,
    currency: product.currency,
    stock: product.stock,
  };
}

export function catalogRouter(deps: HttpDeps): Router {
  const router = Router();

  router.get(
    '/products',
    asyncHandler(async (_req, res) => {
      const products = await deps.listProducts.execute();
      res.status(200).json({ products: products.map(toProductView) });
    }),
  );

  router.get(
    '/products/:id',
    asyncHandler(async (req, res) => {
      const product = await deps.getProduct.execute(req.params.id);
      res.status(200).json({ product: toProductView(product) });
    }),
  );

  router.post(
    '/products',
    requireAuth(deps.authenticate),
    requirePermission((actor) => deps.accessPolicy.canAdminister(actor)),
    asyncHandler(async (req, res) => {
      const product = await deps.createProduct.execute(req.body ?? {});
      res.status(201).json({ product: toProductView(product) });
    }),
  );

  router.patch(
    '/products/:id',
    requireAuth(deps.authenticate),
    requirePermission((actor) => deps.accessPolicy.canAdminister(actor)),
    asyncHandler(async (req, res) => {
      const product = await deps.updateProduct.execute(req.params.id, req.body ?? {});
      res.status(200).json({ product: toProductView(product) });
    }),
  );

  return router;
}
