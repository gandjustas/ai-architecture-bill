import { Router, type RequestHandler } from 'express';
import { currentActor, param, requireRole } from '../../shared/http/auth';
import { Body } from '../../shared/http/body';
import type { CreateProduct, GetProduct, ListProducts, UpdateProduct } from '../application';

export interface CatalogHttpDeps {
  createProduct: CreateProduct;
  updateProduct: UpdateProduct;
  listProducts: ListProducts;
  getProduct: GetProduct;
  requireAuth: RequestHandler;
}

export function catalogRouter(deps: CatalogHttpDeps): Router {
  const router = Router();

  router.get('/products', async (_req, res) => {
    res.json(await deps.listProducts.execute());
  });

  router.get('/products/:id', async (req, res) => {
    res.json(await deps.getProduct.execute(param(req, 'id')));
  });

  router.post('/products', deps.requireAuth, requireRole('admin'), async (req, res) => {
    const body = new Body(req.body);
    const product = await deps.createProduct.execute(currentActor(res), {
      name: body.string('name'),
      description: body.optionalString('description'),
      priceKopecks: body.integer('priceKopecks'),
      currency: body.optionalString('currency'),
      stock: body.integer('stock'),
    });
    res.status(201).json(product);
  });

  router.patch('/products/:id', deps.requireAuth, requireRole('admin'), async (req, res) => {
    const body = new Body(req.body);
    const product = await deps.updateProduct.execute(currentActor(res), param(req, 'id'), {
      name: body.optionalString('name'),
      description: body.optionalString('description'),
      priceKopecks: body.optionalInteger('priceKopecks'),
      currency: body.optionalString('currency'),
      stock: body.optionalInteger('stock'),
    });
    res.json(product);
  });

  return router;
}
