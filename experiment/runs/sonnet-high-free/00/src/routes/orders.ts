import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requireRole } from '../auth';
import { asyncHandler, HttpError } from '../errors';
import { cancelOrder, createOrderFromCart, getOrder, listOrders, payOrder } from '../services/orders';
import { idParam, pagination } from './common';

export const ordersRouter = Router();

ordersRouter.use(authenticate);

const listQuery = pagination.extend({
  status: z.enum(['pending', 'paid', 'cancelled']).optional(),
  userId: idParam.optional(),
});

const payBody = z.object({
  card: z.object({
    number: z
      .string()
      .transform((s) => s.replace(/[\s-]/g, ''))
      .pipe(z.string().regex(/^\d{13,19}$/, 'Номер карты: 13–19 цифр')),
    expMonth: z.number().int().min(1).max(12),
    expYear: z.number().int().min(2000).max(2100),
    cvv: z.string().regex(/^\d{3,4}$/, 'CVV: 3–4 цифры'),
    holder: z.string().trim().max(100).optional(),
  }),
});

/** Заказы: покупатель видит свои, администратор — все (фильтры: status, userId). */
ordersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const filter = listQuery.parse(req.query);
    res.json(await listOrders(user, filter));
  }),
);

ordersRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    res.json(await getOrder(currentUser(req), idParam.parse(req.params.id)));
  }),
);

/** Оформить заказ из корзины (остатки списываются сразу). */
ordersRouter.post(
  '/',
  requireRole('customer'),
  asyncHandler(async (req, res) => {
    res.status(201).json(await createOrderFromCart(currentUser(req)));
  }),
);

ordersRouter.post(
  '/:id/pay',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const orderId = idParam.parse(req.params.id);
    const { card } = payBody.parse(req.body);

    const result = await payOrder(user, orderId, card);
    if (!result.ok) {
      throw new HttpError(402, 'payment_declined', result.message, {
        reason: result.payment.failureReason,
        paymentId: result.payment.id,
      });
    }
    res.json({ order: result.order, payment: result.payment });
  }),
);

/** Отмена ещё не оплаченного заказа с возвратом остатков на склад. */
ordersRouter.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    res.json(await cancelOrder(currentUser(req), idParam.parse(req.params.id)));
  }),
);
