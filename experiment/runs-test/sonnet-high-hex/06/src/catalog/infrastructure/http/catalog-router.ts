import { RequestHandler, Router } from 'express';
import { bodyOf, principalOf } from '../../../infrastructure/http/http-support';
import { CreateProduct, GetProduct, ListProducts, UpdateProduct } from '../../application/use-cases';

/** Driving adapter: HTTP controllers for the catalog context. */
export function createCatalogRouter(
  useCases: {
    create: CreateProduct;
    update: UpdateProduct;
    list: ListProducts;
    get: GetProduct;
  },
  authenticated: RequestHandler,
): Router {
  const router = Router();

  router.get('/products', async (_req, res) => {
    res.json(await useCases.list.execute());
  });

  router.get('/products/:id', async (req, res) => {
    res.json(await useCases.get.execute(String(req.params.id)));
  });

  router.post('/products', authenticated, async (req, res) => {
    const body = bodyOf(req);
    const product = await useCases.create.execute(principalOf(res), {
      name: body.name,
      description: body.description,
      priceKopecks: body.priceKopecks,
      currency: body.currency,
      stock: body.stock,
    });
    res.status(201).json(product);
  });

  router.patch('/products/:id', authenticated, async (req, res) => {
    const body = bodyOf(req);
    const product = await useCases.update.execute(principalOf(res), String(req.params.id), {
      name: body.name,
      description: body.description,
      priceKopecks: body.priceKopecks,
      currency: body.currency,
      stock: body.stock,
    });
    res.json(product);
  });

  return router;
}
