import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, idSchema, paginationSchema, parse } from '../http';
import { authenticate, currentUser } from '../middleware/auth';
import { cancelOrder, checkout, getOrder, listOrders, payOrder } from '../services/orders';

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

const paySchema = z.object({ card: cardSchema });

const listQuerySchema = paginationSchema.extend({
  status: z.enum(['awaiting_payment', 'payment_processing', 'paid', 'cancelled']).optional(),
  // Honoured for admins only; customers always get their own orders.
  userId: idSchema.optional(),
});

export const ordersRouter = Router();
ordersRouter.use(authenticate);

/** Places an order from the current cart. */
ordersRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const order = await checkout(currentUser(req));
    res.status(201).json(order);
  }),
);

/** Customers see their own orders, admins see all (optionally filtered). */
ordersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = parse(listQuerySchema, req.query);
    const items = await listOrders(currentUser(req), query);
    res.json({ items, limit: query.limit, offset: query.offset });
  }),
);

ordersRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    res.json(await getOrder(id, currentUser(req)));
  }),
);

ordersRouter.post(
  '/:id/pay',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const { card } = parse(paySchema, req.body);
    res.json(await payOrder(id, currentUser(req), card));
  }),
);

ordersRouter.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    res.json(await cancelOrder(id, currentUser(req)));
  }),
);
