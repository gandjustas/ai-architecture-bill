import { Router } from 'express';
import { asyncHandler, parseId } from '../utils/asyncHandler';
import { authenticate, requireRole } from '../middleware/auth';
import {
  checkout,
  listOrders,
  getOrder,
  payOrder,
  cancelOrder,
  deliverOrder,
  startAssembly,
  toSupportView,
} from '../services/orderService';
import { badRequest } from '../errors';

export const ordersRouter = Router();

ordersRouter.use(authenticate);

// List orders: customers see their own, manager/admin see all, support sees a
// payment-only view; all with ?status= filter.
ordersRouter.get('/', asyncHandler(async (req, res) => {
  const role = req.user!.role;
  const limit = Math.min(Number(req.query.limit ?? 100) || 100, 500);
  const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
  const userId = role === 'customer' ? req.user!.id : null;
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (status && !['pending', 'paid', 'delivered', 'cancelled'].includes(status)) {
    throw badRequest('status must be one of: pending, paid, delivered, cancelled');
  }
  const orders = await listOrders(userId, limit, offset, status);
  if (role === 'support') {
    res.json({ orders: orders.map(toSupportView), count: orders.length, view: 'payments' });
    return;
  }
  res.json({ orders, count: orders.length });
}));

// Checkout: create an order from the cart (stock is reserved at this point).
// Customers place orders; admins are allowed for testing/support purposes.
// Optional body: { promo_code: "SALE20" } — applied at checkout.
ordersRouter.post('/', requireRole('customer', 'admin'), asyncHandler(async (req, res) => {
  const promoCode = req.body?.promo_code;
  const order = await checkout(req.user!.id, promoCode);
  res.status(201).json({ order });
}));

ordersRouter.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await getOrder(id, req.user!.id, req.user!.role);
  if (req.user!.role === 'support') {
    res.json({ order: toSupportView(order), view: 'payments' });
    return;
  }
  res.json({ order });
}));

// Pay a pending order — the buyer chooses the payment method:
//   card:   { method: 'card', cardNumber, expMonth, expYear, cvv }
//   paypal: { method: 'paypal', payerEmail }
// `method` defaults to 'card' for backward compatibility.
ordersRouter.post('/:id/pay', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const body = req.body ?? {};
  const method = body.method ?? 'card';

  if (method === 'card') {
    const { cardNumber, expMonth, expYear, cvv } = body;
    if (typeof cardNumber !== 'string' || !cardNumber.trim()) {
      throw badRequest('cardNumber is required');
    }
    if (typeof expMonth !== 'string' || typeof expYear !== 'string' || typeof cvv !== 'string') {
      throw badRequest('expMonth, expYear and cvv are required');
    }
    const { order, payment } = await payOrder(id, req.user!.id, req.user!.role, {
      method: 'card',
      cardNumber,
      expMonth,
      expYear,
      cvv,
    });
    res.json({ order, payment });
    return;
  }

  if (method === 'paypal') {
    const { payerEmail } = body;
    if (typeof payerEmail !== 'string' || !payerEmail.trim()) {
      throw badRequest('payerEmail is required');
    }
    const { order, payment } = await payOrder(id, req.user!.id, req.user!.role, {
      method: 'paypal',
      payerEmail,
    });
    res.json({ order, payment });
    return;
  }

  throw badRequest('method must be "card" or "paypal"');
}));

// Mark a paid order as delivered (admin action — fulfillment).
ordersRouter.post('/:id/deliver', requireRole('admin'), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await deliverOrder(id);
  res.json({ order });
}));

// Mark an order as assembled (admin/warehouse action). Once assembly has
// started the order cannot be cancelled.
ordersRouter.post('/:id/assemble', requireRole('admin'), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await startAssembly(id);
  res.json({ order });
}));

// Cancel an order — pending: restock only; paid: refund via the original
// gateway + restock. The cancellation reason is required and is recorded on
// the order, included in the refund result and in the buyer notification.
// Delivered/cancelled/assembled orders cannot be cancelled.
ordersRouter.post('/:id/cancel', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const { reason } = req.body ?? {};
  const { order, refund, notification } = await cancelOrder(id, req.user!.id, req.user!.role, reason);
  res.json({ order, refund, notification });
}));
