import { RequestHandler, Router } from 'express';
import { actorOf } from '../../http/middleware';
import { CreateProduct, GetProduct, ListProducts, UpdateProduct } from '../application/use-cases';

export function catalogRouter(deps: {
  list: ListProducts;
  get: GetProduct;
  create: CreateProduct;
  update: UpdateProduct;
  auth: RequestHandler;
}): Router {
  const r = Router();

  r.get('/products', async (_req, res) => {
    res.json(await deps.list.execute());
  });

  r.get('/products/:id', async (req, res) => {
    res.json(await deps.get.execute(String(req.params.id)));
  });

  r.post('/products', deps.auth, async (req, res) => {
    const body = req.body ?? {};
    const product = await deps.create.execute(actorOf(res), {
      name: body.name,
      priceKopecks: body.priceKopecks,
      currency: body.currency,
      stock: body.stock,
    });
    res.status(201).json(product);
  });

  r.patch('/products/:id', deps.auth, async (req, res) => {
    const body = req.body ?? {};
    res.json(await deps.update.execute(actorOf(res), String(req.params.id), { stock: body.stock, priceKopecks: body.priceKopecks, currency: body.currency }));
  });

  return r;
}
