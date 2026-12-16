import { Router } from 'express';
import { asyncHandler, parseId } from '../utils/asyncHandler';
import { authenticate, requireRole } from '../middleware/auth';
import {
  getCart,
  addItem,
  setItemQuantity,
  removeItem,
  clearCart,
} from '../services/cartService';
import { badRequest } from '../errors';

export const cartRouter = Router();

cartRouter.use(authenticate, requireRole('customer', 'admin'));

cartRouter.get('/', asyncHandler(async (req, res) => {
  const cart = await getCart(req.user!.id);
  res.json(cart);
}));

cartRouter.post('/', asyncHandler(async (req, res) => {
  const { product_id, quantity } = req.body ?? {};
  const productId = Number(product_id);
  if (!Number.isInteger(productId) || productId <= 0) {
    throw badRequest('product_id must be a positive integer');
  }
  const qty = Number(quantity ?? 1);
  await addItem(req.user!.id, productId, qty);
  const cart = await getCart(req.user!.id);
  res.status(201).json(cart);
}));

cartRouter.patch('/:productId', asyncHandler(async (req, res) => {
  const productId = parseId(req.params.productId, 'product id');
  const { quantity } = req.body ?? {};
  if (quantity === undefined) throw badRequest('quantity is required');
  await setItemQuantity(req.user!.id, productId, Number(quantity));
  const cart = await getCart(req.user!.id);
  res.json(cart);
}));

cartRouter.delete('/:productId', asyncHandler(async (req, res) => {
  const productId = parseId(req.params.productId, 'product id');
  await removeItem(req.user!.id, productId);
  const cart = await getCart(req.user!.id);
  res.json(cart);
}));

cartRouter.delete('/', asyncHandler(async (req, res) => {
  await clearCart(req.user!.id);
  res.json({ cleared: true });
}));
