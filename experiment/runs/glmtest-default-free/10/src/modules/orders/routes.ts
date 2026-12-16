import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireAdmin, requireManagerOrAdmin } from '../../middleware/auth';
import { parse, parseId } from '../../middleware/validate';
import {
  cancelOrder,
  capturePayPalOrder,
  checkout,
  deliverOrder,
  getOrderForUser,
  listOrders,
  payOrder,
  refundOrderItems,
  startPicking,
} from './service';

const cancelSchema = z.object({
  reason: z.string().trim().min(1, 'reason is required'),
});

const refundItemsSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.number().int('productId must be an integer').positive('productId must be positive'),
        quantity: z.number().int('quantity must be an integer').positive('quantity must be positive'),
      }),
    )
    .min(1, 'items must not be empty'),
  reason: z.string().trim().min(1, 'reason cannot be empty').max(500).optional(),
});

const paySchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('card'),
    cardNumber: z
      .string()
      .transform((value) => value.replace(/[\s-]+/g, ''))
      .refine((value) => /^\d{13,19}$/.test(value), 'cardNumber must be 13-19 digits'),
    expiry: z
      .string()
      .trim()
      .regex(/^(0[1-9]|1[0-2])\/\d{2}$/, 'expiry must be in MM/YY format'),
    cvv: z.string().trim().regex(/^\d{3}$/, 'cvv must be 3 digits'),
    holder: z.string().trim().min(1).optional(),
    amount: z.number().int('amount must be an integer').positive('amount must be positive').optional(),
  }),
  z.object({
    method: z.literal('paypal'),
    amount: z.number().int('amount must be an integer').positive('amount must be positive').optional(),
  }),
]);

const paypalCaptureSchema = z.object({
  approvalToken: z.string().trim().min(1, 'approvalToken is required'),
  accountEmail: z
    .string()
    .trim()
    .toLowerCase()
    .email('accountEmail must be a valid email address'),
});

const regionSchema = z.string().trim().toLowerCase().min(1, 'region is required').max(100);

const deliveryAddressSchema = z
  .object({
    region: regionSchema,
    city: z.string().trim().min(1, 'city is required').max(100),
    street: z.string().trim().min(1, 'street is required').max(200),
    postalCode: z.string().trim().max(20).optional(),
  })
  .strict();

const checkoutSchema = z.object({
  promoCode: z.string().max(64, 'promoCode is too long').optional(),
  deliveryAddress: deliveryAddressSchema,
});

export const orderRouter = Router();

orderRouter.use(requireAuth);

orderRouter.post('/', async (req, res) => {
  const body = parse(checkoutSchema, req.body ?? {});
  const order = await checkout(req.user!.id, body.promoCode, body.deliveryAddress);
  res.status(201).json(order);
});

orderRouter.get('/', async (req, res) => {
  const orders = await listOrders(req.user!);
  res.status(200).json(orders);
});

orderRouter.get('/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const order = await getOrderForUser(req.user!, id);
  res.status(200).json(order);
});

orderRouter.post('/:id/pay', async (req, res) => {
  const id = parseId(req.params.id);
  const request = parse(paySchema, req.body);
  const result = await payOrder(req.user!.id, id, request);
  if (result.kind === 'paypal-session') {
    res.status(200).json({
      order: result.order,
      payment: result.payment,
      approvalUrl: result.approvalUrl,
      approvalToken: result.approvalToken,
    });
    return;
  }
  res.status(200).json({ order: result.order, payment: result.payment });
});

orderRouter.post('/:id/paypal/capture', async (req, res) => {
  const id = parseId(req.params.id);
  const body = parse(paypalCaptureSchema, req.body);
  const result = await capturePayPalOrder(req.user!.id, id, body);
  res.status(200).json({ order: result.order, payment: result.payment });
});

orderRouter.post('/:id/cancel', async (req, res) => {
  const id = parseId(req.params.id);
  const body = parse(cancelSchema, req.body ?? {});
  const order = await cancelOrder(req.user!, id, body.reason);
  res.status(200).json(order);
});

// Admin starts warehouse picking; from that moment the order cannot be cancelled.
orderRouter.post('/:id/pick', requireAuth, requireAdmin, async (req, res) => {
  const id = parseId(req.params.id);
  const order = await startPicking(id);
  res.status(200).json(order);
});

// Manager or admin refunds specific order items without cancelling the order.
orderRouter.post('/:id/refund', requireAuth, requireManagerOrAdmin, async (req, res) => {
  const id = parseId(req.params.id);
  const body = parse(refundItemsSchema, req.body);
  const result = await refundOrderItems(req.user!, id, body);
  res.status(200).json({ order: result.order, refunds: result.refunds });
});

// Admin marks a paid order as delivered.
orderRouter.post('/:id/deliver', requireAuth, requireAdmin, async (req, res) => {
  const id = parseId(req.params.id);
  const order = await deliverOrder(id);
  res.status(200).json(order);
});
