import { RequestHandler, Router } from 'express';
import { adminOnly } from '../../../http/middleware';
import { CreateProduct, ListProducts } from '../application/usecases';

export function catalogController(
  listProducts: ListProducts,
  createProduct: CreateProduct,
  auth: RequestHandler,
): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    res.json({ products: await listProducts.execute() });
  });

  router.post('/', auth, adminOnly, async (req, res) => {
    const product = await createProduct.execute(req.body ?? {});
    res.status(201).json({ product });
  });

  return router;
}
