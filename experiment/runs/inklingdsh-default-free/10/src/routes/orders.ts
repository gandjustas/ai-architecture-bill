import { Router } from 'express';
import { asyncHandler, parseId } from '../utils/asyncHandler';
import { authenticate, requireRole } from '../middleware/auth';
import {
  checkout,
  listOrders,
  getOrder,
  payOrder,
  cancelOrder,
  refundOrderParts,
  deliverOrder,
  startAssembly,
  toSupportView,
} from '../services/orderService';
import { badRequest } from '../errors';

export const ordersRouter = Router();

ordersRouter.use(authenticate);

// List orders: customers see their own, manager/admin see their region,
// support sees the payment view of their region; all with ?status= filter.
ordersRouter.get('/', asyncHandler(async (req, res) => {
  const role = req.user!.role;
  const limit = Math.min(Number(req.query.limit ?? 100) || 100, 500);
  const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (status && !['pending', 'paid', 'delivered', 'cancelled'].includes(status)) {
    throw badRequest('status must be one of: pending, paid, delivered, cancelled');
  }
  const viewer = role === 'customer'
    ? { userId: req.user!.id, region: null }
    : { userId: null, region: req.user!.region };
  const orders = await listOrders(viewer, limit, offset, status);
  if (role === 'support') {
    res.json({ orders: orders.map(toSupportView), count: orders.length, view: 'payments' });
    return;
  }
  res.json({ orders, count: orders.length });
}));

// Checkout: create an order from the cart (stock is reserved at this point).
// Customers place orders; admins are allowed for testing/support purposes.
// Body: { promo_code?: "SALE20", delivery_address: { line, region, city? } } —
// the delivery address is required; its region scopes the order for ops teams.
ordersRouter.post('/', requireRole('customer', 'admin'), asyncHandler(async (req, res) => {
  const promoCode = req.body?.promo_code;
  const deliveryAddress = req.body?.delivery_address;
  const order = await checkout(req.user!.id, promoCode, deliveryAddress);
  res.status(201).json({ order });
}));

ordersRouter.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await getOrder(id, { userId: req.user!.id, role: req.user!.role, region: req.user!.region });
  if (req.user!.role === 'support') {
    res.json({ order: toSupportView(order), view: 'payments' });
    return;
  }
  res.json({ order });
}));

// Pay a pending order — the buyer chooses the payment method:
//   card:   { method: 'card', cardNumber, expMonth, expYear, cvv, amount_kopecks? }
//   paypal: { method: 'paypal', payerEmail, amount_kopecks? }
// `method` defaults to 'card' for backward compatibility.
// `amount_kopecks` is optional — defaults to the remaining balance.
// Overpayment is forbidden. The order becomes paid once the sum of
// successful payments reaches the order total.
ordersRouter.post('/:id/pay', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const body = req.body ?? {};
  const method = body.method ?? 'card';

  const amountRaw = body.amount_kopecks;
  let amount: number | undefined;
  if (amountRaw !== undefined) {
    if (typeof amountRaw !== 'number' || !Number.isSafeInteger(amountRaw) || amountRaw <= 0) {
      throw badRequest('amount_kopecks must be a positive integer');
    }
    amount = amountRaw;
  }

  if (method === 'card') {
    const { cardNumber, expMonth, expYear, cvv } = body;
    if (typeof cardNumber !== 'string' || !cardNumber.trim()) {
      throw badRequest('cardNumber is required');
    }
    if (typeof expMonth !== 'string' || typeof expYear !== 'string' || typeof cvv !== 'string') {
      throw badRequest('expMonth, expYear and cvv are required');
    }
    const { order, payment } = await payOrder(id, req.user!.id, req.user!.role, req.user!.region, {
      method: 'card',
      cardNumber,
      expMonth,
      expYear,
      cvv,
      amount_kopecks: amount,
    });
    res.json({ order, payment });
    return;
  }

  if (method === 'paypal') {
    const { payerEmail } = body;
    if (typeof payerEmail !== 'string' || !payerEmail.trim()) {
      throw badRequest('payerEmail is required');
    }
    const { order, payment } = await payOrder(id, req.user!.id, req.user!.role, req.user!.region, {
      method: 'paypal',
      payerEmail,
      amount_kopecks: amount,
    });
    res.json({ order, payment });
    return;
  }

  throw badRequest('method must be "card" or "paypal"');
}));

// Mark a paid order as delivered (admin action — fulfillment).
ordersRouter.post('/:id/deliver', requireRole('admin'), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await deliverOrder(id, req.user!.region);
  res.json({ order });
}));

// Mark an order as assembled (admin/warehouse action). Once assembly has
// started the order cannot be cancelled.
ordersRouter.post('/:id/assemble', requireRole('admin'), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const order = await startAssembly(id, req.user!.region);
  res.json({ order });
}));

// Cancel an order — pending with no payments: restock only; any order with
// successful payments (partially or fully paid): refund the remaining amount
// via its own gateway + restock. The cancellation reason is required and is
// recorded on the order, included in the refund result and in the buyer
// notification. Delivered/cancelled/assembled orders cannot be cancelled.
ordersRouter.post('/:id/cancel', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const { reason } = req.body ?? {};
  const { order, refund, notification } = await cancelOrder(id, req.user!.id, req.user!.role, reason, req.user!.region);
  res.json({ order, refund, notification });
}));

// Refund part of an order — manager/admin only, region-scoped. Returns the
// positions the buyer returned; the order is NOT cancelled. The refund is
// computed per returned position with the order's discount taken into account,
// recorded on the order (refunds list) and spread across the order's payments.
// Manager/admin only — customer/support: 403.
ordersRouter.post('/:id/refund', requireRole('manager', 'admin'), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const body = req.body ?? {};
  const { reason, items } = body;
  const { order, refund } = await refundOrderParts(id, req.user!.role, req.user!.region, {
    items: items as { product_id: number; quantity: number }[],
    reason,
  });
  res.status(201).json({ order, refund });
}));
