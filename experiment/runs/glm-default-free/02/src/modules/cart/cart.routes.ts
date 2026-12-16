import { Router } from 'express';
import { asyncHandler } from '../../lib/asyncHandler';
import { getInteger, parseId, requireBody } from '../../lib/validate';
import {
  addToCart,
  clearCart,
  getCart,
  removeFromCart,
  updateCartItem,
} from './cart.service';

export const cartRouter = Router();

cartRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await getCart(req.user!.id));
  }),
);

cartRouter.post(
  '/items',
  asyncHandler(async (req, res) => {
    const body = requireBody(req.body);
    const productId = getInteger(body, 'productId', { min: 1 });
    const quantity = getInteger(body, 'quantity', { min: 1, max: 10000 });
    res.status(201).json(await addToCart(req.user!.id, productId, quantity));
  }),
);

cartRouter.patch(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    const body = requireBody(req.body);
    const quantity = getInteger(body, 'quantity', { min: 1, max: 10000 });
    res.json(await updateCartItem(req.user!.id, parseId(req.params.productId, 'id товара'), quantity));
  }),
);

cartRouter.delete(
  '/items/:productId',
  asyncHandler(async (req, res) => {
    res.json(await removeFromCart(req.user!.id, parseId(req.params.productId, 'id товара')));
  }),
);

cartRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await clearCart(req.user!.id));
  }),
);
