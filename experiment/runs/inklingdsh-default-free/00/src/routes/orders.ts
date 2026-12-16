import { Router } from 'express';
import { asyncHandler, parseId } from '../utils/asyncHandler';
import { authenticate } from '../middleware/auth';
import {
  checkout,
  listOrders,
  getOrder,
  payOrder,
  cancelOrder,
} from '../services/orderService';
import { badRequest } from '../errors';

export const ordersRouter = Router();

ordersRouter.use(authenticate);

// List orders: customers see their own, admins see all (with ?status= filter).
ordersRouter.get('/', asyncHandler(async (req, res) => {
  const role = req.user!.role;
  const limit = Math.min(Number(req.query.limit ?? 100) || 100, 500);
  const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
  const userId = role === 'admin' ? null : req.user!.id;
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (status && !['pending', 'paid', 'cancelled'].includes(status)) {
    throw badRequest('status must be one of: pending, paid, cancelled');
  }
  const orders = await listOrders(userId, limit, offset, status);
  res.json({ orders, count: orders.length });
}));

// Checkout: create an order from the cart (stock is reserved at this point).
ordersRouter.post('/', asyncHandler(async (req, res) => {
  const order = await checkout(req.user!.id);
  res.status(201).json({ order });
}));

ordersRouter.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await getOrder(id, req.user!.id, req.user!.role);
  res.json({ order });
}));

// Pay a pending order via the stub gateway.
ordersRouter.post('/:id/pay', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const { cardNumber, expMonth, expYear, cvv } = req.body ?? {};
  if (typeof cardNumber !== 'string' || !cardNumber.trim()) {
    throw badRequest('cardNumber is required');
  }
  if (typeof expMonth !== 'string' || typeof expYear !== 'string' || typeof cvv !== 'string') {
    throw badRequest('expMonth, expYear and cvv are required');
  }
  const { order, payment } = await payOrder(id, req.user!.id, req.user!.role, {
    cardNumber,
    expMonth,
    expYear,
    cvv,
  });
  res.json({ order, payment });
}));

// Cancel a pending order — returns reserved stock to the warehouse.
ordersRouter.post('/:id/cancel', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await cancelOrder(id, req.user!.id, req.user!.role);
  res.json({ order });
}));
