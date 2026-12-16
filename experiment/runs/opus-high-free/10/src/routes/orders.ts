import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, idSchema, paginationSchema, parse } from '../http';
import { authenticate, currentUser, requireAnyPermission, requirePermission } from '../middleware/auth';
import { CURRENCIES } from '../money';
import { regionCodeSchema } from '../regions';
import { cancelOrder } from '../services/cancellation';
import { checkout, getOrder, listOrders, markDelivered, ORDER_STATUSES, startAssembly } from '../services/orders';
import { capturePaypalPayment, payByCard, startPaypalPayment } from '../services/payments';
import { createReturn, retryReturn } from '../services/returns';

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const cardSchema = z
  .object({
    number: z
      .string()
      .transform((s) => s.replace(/[\s-]/g, ''))
      .refine((s) => /^\d{12,19}$/.test(s), 'Card number must contain 12-19 digits')
      .refine(luhnValid, 'Invalid card number'),
    expMonth: z.number().int().min(1).max(12),
    expYear: z.number().int().min(2000).max(2100),
    cvc: z.string().regex(/^\d{3,4}$/, 'CVC must be 3 or 4 digits'),
    holder: z.string().trim().max(100).optional(),
  })
  .refine(
    (c) => {
      const now = new Date();
      const currentMonth = now.getUTCFullYear() * 12 + now.getUTCMonth() + 1;
      return c.expYear * 12 + c.expMonth >= currentMonth;
    },
    { message: 'Card has expired', path: ['expMonth'] },
  );

// Amount of this payment in minor units of the order's currency. Optional: by default
// the payment covers everything still outstanding. An order may be paid in several
// parts, by any mix of methods; more than the outstanding amount is refused.
const amountSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional();

// The buyer chooses the payment method.
const paySchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('card'), card: cardSchema, amountMinor: amountSchema }),
  z.object({ method: z.literal('paypal'), amountMinor: amountSchema }),
]);

const deliveryAddressSchema = z.object({
  // Region of delivery; determines which regional staff see and handle the order.
  region: regionCodeSchema,
  city: z.string().trim().min(1).max(100),
  line: z.string().trim().min(1).max(200),
  postalCode: z.string().trim().regex(/^[0-9A-Za-z -]{3,12}$/, 'Invalid postal code').optional(),
  recipient: z.string().trim().min(1).max(100).optional(),
  phone: z.string().trim().regex(/^\+?[0-9 ()-]{5,20}$/, 'Invalid phone number').optional(),
});

const checkoutSchema = z.object({
  promoCode: z.string().max(64).optional(),
  deliveryAddress: deliveryAddressSchema,
});

const cancelSchema = z.object({
  // 255: PayPal's limit for the note shown to the payer with a refund.
  reason: z.string().trim().min(1, 'A cancellation reason is required').max(255),
});

const returnSchema = z.object({
  items: z
    .array(z.object({ productId: idSchema, quantity: z.number().int().positive().max(1_000_000) }))
    .min(1, 'At least one item is required')
    .max(500),
  // 255: PayPal's limit for the note shown to the payer with a refund.
  reason: z.string().trim().min(1, 'A return reason is required').max(255),
});

const listQuerySchema = paginationSchema.extend({
  status: z.enum(ORDER_STATUSES).optional(),
  currency: z.enum(CURRENCIES).optional(),
  // Both only narrow the caller's visible set (own orders and/or own region's orders).
  userId: idSchema.optional(),
  region: regionCodeSchema.optional(),
});

// Route guards reject callers lacking any relevant permission early; the services
// make the precise decision (own vs any order, refund rights).
export const ordersRouter = Router();
ordersRouter.use(authenticate);

/** Places an order from the current cart: `{deliveryAddress, promoCode?}`. */
ordersRouter.post(
  '/',
  requirePermission('cart:use'),
  asyncHandler(async (req, res) => {
    const body = parse(checkoutSchema, req.body ?? {});
    const order = await checkout(currentUser(req), body);
    res.status(201).json(order);
  }),
);

/** Customers see their own orders; managers and admins see the orders of their region. */
ordersRouter.get(
  '/',
  requireAnyPermission('orders:read:own', 'orders:read:region'),
  asyncHandler(async (req, res) => {
    const query = parse(listQuerySchema, req.query);
    const items = await listOrders(currentUser(req), query);
    res.json({ items, limit: query.limit, offset: query.offset });
  }),
);

ordersRouter.get(
  '/:id',
  requireAnyPermission('orders:read:own', 'orders:read:region'),
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    res.json(await getOrder(id, currentUser(req)));
  }),
);

/**
 * Pays the whole outstanding amount or a part of it (`amountMinor`):
 * card   -> charged immediately, 200 with the order (status `paid` once fully paid,
 *           otherwise still `awaiting_payment` with a smaller `outstandingMinor`);
 * paypal -> 202 with `payment.approveUrl`; send the buyer there, then call /paypal/capture.
 */
ordersRouter.post(
  '/:id/pay',
  requirePermission('orders:pay:own'),
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const body = parse(paySchema, req.body);
    if (body.method === 'card') {
      res.json(await payByCard(id, currentUser(req), body.card, body.amountMinor));
    } else {
      res.status(202).json(await startPaypalPayment(id, currentUser(req), body.amountMinor));
    }
  }),
);

/** Completes a PayPal payment after the buyer approved it on PayPal. */
ordersRouter.post(
  '/:id/paypal/capture',
  requirePermission('orders:pay:own'),
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    res.json(await capturePaypalPayment(id, currentUser(req)));
  }),
);

/**
 * Cancels an order whose assembly has not started. Every successful payment of a paid
 * or partly paid order is refunded through the provider it was made with (needs
 * refunds:create); stock is returned and the customer is notified. If only some refunds
 * succeed, the order stays in refund_processing and calling this again retries the rest. The reason is mandatory and goes into the refund and the
 * notification. Customers cancel their own orders, managers and admins the orders of their region.
 */
ordersRouter.post(
  '/:id/cancel',
  requireAnyPermission('orders:cancel:own', 'orders:cancel:region'),
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const { reason } = parse(cancelSchema, req.body);
    res.json(await cancelOrder(id, currentUser(req), reason));
  }),
);

/**
 * Manager or admin of the order's region: refunds part of the items of a paid (or
 * delivered) order without cancelling it: `{items: [{productId, quantity}], reason}`.
 * The amount is the items' value with the order's discount, spread over the order's
 * payments; the items go back to stock. 201 with `{order, returnId}`.
 */
ordersRouter.post(
  '/:id/returns',
  requirePermission('orders:return:region', 'refunds:create'),
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const { items, reason } = parse(returnSchema, req.body);
    res.status(201).json(await createReturn(id, currentUser(req), items, reason));
  }),
);

/** Retries the failed refunds of a partly refunded item return. */
ordersRouter.post(
  '/:id/returns/:returnId/retry',
  requirePermission('orders:return:region', 'refunds:create'),
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const returnId = parse(idSchema, req.params.returnId);
    res.json(await retryReturn(id, returnId, currentUser(req)));
  }),
);

/** Admin of the order's region: marks that assembly has started; from then on the order cannot be cancelled. */
ordersRouter.post(
  '/:id/start-assembly',
  requirePermission('orders:assemble'),
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    res.json(await startAssembly(id, currentUser(req)));
  }),
);

/** Admin of the order's region: marks a paid, assembled order as delivered (final). */
ordersRouter.post(
  '/:id/deliver',
  requirePermission('orders:deliver'),
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    res.json(await markDelivered(id, currentUser(req)));
  }),
);
