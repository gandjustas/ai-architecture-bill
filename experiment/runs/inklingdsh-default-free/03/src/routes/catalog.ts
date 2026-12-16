import { Router } from 'express';
import { asyncHandler, parseId } from '../utils/asyncHandler';
import { listProducts, getProduct } from '../services/productService';

export const catalogRouter = Router();

// Public catalog — no authentication required.
catalogRouter.get('/products', asyncHandler(async (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const currency = typeof req.query.currency === 'string' ? req.query.currency : undefined;
  const products = await listProducts(search, currency);
  res.json({ products });
}));

catalogRouter.get('/products/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'product id');
  const product = await getProduct(id);
  res.json({ product });
}));
