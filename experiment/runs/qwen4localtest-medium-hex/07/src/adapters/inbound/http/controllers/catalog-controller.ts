import { Router } from 'express';
import { Container } from '../../../../di/container';
import { asyncHandler } from '../error-handler';
import { requireAdmin } from '../middleware/auth';

/** Inbound adapter: HTTP controller for the catalog context. */
export function createCatalogRouter(container: Container): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      res.json(await container.catalog.listProducts.execute());
    }),
  );

  router.post(
    '/',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const { name, priceCents, stock, currency } = req.body ?? {};
      const product = await container.catalog.createProduct.execute(req.actor!, { name, priceCents, stock, currency });
      res.status(201).json(product);
    }),
  );

  router.patch(
    '/:id',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const { name, priceCents, stock, currency } = req.body ?? {};
      const product = await container.catalog.updateProduct.execute(req.actor!, String(req.params.id), {
        name,
        priceCents,
        stock,
        currency,
      });
      res.json(product);
    }),
  );

  return router;
}