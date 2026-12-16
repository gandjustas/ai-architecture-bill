import { RequestHandler, Router } from 'express';
import { CreateProduct, GetProduct, ListProducts, UpdateProduct } from '../application/useCases';
import { actorOf, wrap } from '../../shared/infrastructure/http';
import { notFound } from '../../shared/domain/errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function catalogRouter(
  auth: RequestHandler,
  uc: { create: CreateProduct; update: UpdateProduct; list: ListProducts; get: GetProduct }
): Router {
  const r = Router();
  r.get('/products', wrap(async (_req, res) => { res.json(await uc.list.execute()); }));
  r.get('/products/:id', wrap(async (req, res) => {
    if (!UUID.test(String(req.params.id))) throw notFound('product not found');
    res.json(await uc.get.execute(String(req.params.id)));
  }));
  r.post('/products', auth, wrap(async (req, res) => {
    res.status(201).json(await uc.create.execute(actorOf(res), req.body));
  }));
  r.patch('/products/:id', auth, wrap(async (req, res) => {
    if (!UUID.test(String(req.params.id))) throw notFound('product not found');
    res.json(await uc.update.execute(actorOf(res), String(req.params.id), req.body));
  }));
  return r;
}
