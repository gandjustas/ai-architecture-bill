import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../errors';
import { stubBuyerApproves, stubGetOrder } from '../services/paypalGateway';

/**
 * Имитация страницы PayPal, на которой покупатель подтверждает платёж.
 * Подключается только вне production (см. app.ts).
 */
export const paypalStubRouter = Router();

const outcomeQuery = z.object({ outcome: z.enum(['approve', 'decline']).default('approve') });

paypalStubRouter.get('/approve/:id', (req, res, next) => {
  try {
    const { outcome } = outcomeQuery.parse(req.query);
    if (!stubBuyerApproves(req.params.id, outcome)) {
      throw new HttpError(404, 'paypal_order_not_found', 'PayPal-заказ не найден или уже оплачен');
    }
    res.json({ id: req.params.id, status: 'APPROVED', note: 'Заглушка PayPal: платёж подтверждён покупателем' });
  } catch (err) {
    next(err);
  }
});

paypalStubRouter.get('/orders/:id', (req, res, next) => {
  const order = stubGetOrder(req.params.id);
  if (!order) return next(new HttpError(404, 'paypal_order_not_found', 'PayPal-заказ не найден'));
  res.json(order);
});
