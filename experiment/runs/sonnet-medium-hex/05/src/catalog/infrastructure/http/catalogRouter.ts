import { Router } from 'express';
import { parseCurrency } from '../../../shared/domain/currency';
import { actorOf, asyncHandler, int, str } from '../../../shared/infrastructure/http/http';
import {
  CreateProduct, GetProduct, ListProducts, UpdateProduct,
} from '../../application/use-cases/productUseCases';

export function createCatalogRouter(
  uc: { create: CreateProduct; update: UpdateProduct; list: ListProducts; get: GetProduct },
  auth: import('express').RequestHandler,
): Router {
  const r = Router();

  r.get('/', asyncHandler(async (_req, res) => { res.json(await uc.list.execute()); }));
  r.get('/:id', asyncHandler(async (req, res) => { res.json(await uc.get.execute(req.params.id)); }));

  r.post('/', auth, asyncHandler(async (req, res) => {
    const b = req.body ?? {};
    res.status(201).json(await uc.create.execute(actorOf(req), {
      name: str(b.name, 'name'),
      description: str(b.description, 'description', { optional: true }),
      priceKopecks: int(b.priceKopecks, 'priceKopecks'),
      currency: parseCurrency(b.currency ?? 'RUB'),
      stock: int(b.stock, 'stock'),
    }));
  }));

  r.patch('/:id', auth, asyncHandler(async (req, res) => {
    const b = req.body ?? {};
    res.json(await uc.update.execute(actorOf(req), req.params.id, {
      ...(b.name !== undefined && { name: str(b.name, 'name') }),
      ...(b.description !== undefined && { description: str(b.description, 'description') }),
      ...(b.priceKopecks !== undefined && { priceKopecks: int(b.priceKopecks, 'priceKopecks') }),
      ...(b.stock !== undefined && { stock: int(b.stock, 'stock') }),
    }));
  }));

  return r;
}
