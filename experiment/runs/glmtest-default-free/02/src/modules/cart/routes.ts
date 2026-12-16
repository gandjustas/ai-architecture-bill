import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth';
import { parse, parseId } from '../../middleware/validate';
import { addItem, clearCart, getCart, removeItem, setItemQuantity } from './service';

const addSchema = z.object({
  productId: z.number().int('productId must be an integer').positive('productId must be positive'),
  quantity: z.number().int('quantity must be an integer').positive('quantity must be positive').optional().default(1),
});

const setQuantitySchema = z.object({
  quantity: z.number().int('quantity must be an integer').positive('quantity must be positive'),
});

export const cartRouter = Router();

cartRouter.use(requireAuth);

cartRouter.get('/', async (req, res) => {
  const cart = await getCart(req.user!.id);
  res.status(200).json(cart);
});

cartRouter.post('/items', async (req, res) => {
  const body = parse(addSchema, req.body);
  const cart = await addItem(req.user!.id, body.productId, body.quantity);
  res.status(201).json(cart);
});

cartRouter.patch('/items/:productId', async (req, res) => {
  const productId = parseId(req.params.productId, 'productId');
  const body = parse(setQuantitySchema, req.body);
  const cart = await setItemQuantity(req.user!.id, productId, body.quantity);
  res.status(200).json(cart);
});

cartRouter.delete('/items/:productId', async (req, res) => {
  const productId = parseId(req.params.productId, 'productId');
  await removeItem(req.user!.id, productId);
  res.status(204).send();
});

cartRouter.delete('/', async (req, res) => {
  await clearCart(req.user!.id);
  res.status(204).send();
});
