import { Response, Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requireRole } from '../auth';
import { asyncHandler, HttpError } from '../errors';
import {
  cancelOrder,
  capturePayPalPayment,
  createOrderFromCart,
  getOrder,
  listOrders,
  markDelivered,
  payOrderByCard,
  PayResult,
  startPayPalPayment,
} from '../services/orders';
import { idParam, pagination } from './common';

export const ordersRouter = Router();

ordersRouter.use(authenticate);

const listQuery = pagination.extend({
  status: z.enum(['pending', 'paid', 'delivered', 'cancelled']).optional(),
  userId: idParam.optional(),
});

const cardDetails = z.object({
  number: z
    .string()
    .transform((s) => s.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^\d{13,19}$/, 'Номер карты: 13–19 цифр')),
  expMonth: z.number().int().min(1).max(12),
  expYear: z.number().int().min(2000).max(2100),
  cvv: z.string().regex(/^\d{3,4}$/, 'CVV: 3–4 цифры'),
  holder: z.string().trim().max(100).optional(),
});

// Способ оплаты выбирает покупатель. Для обратной совместимости тело {card: {...}} без method = карта.
const payBody = z.preprocess(
  (v) =>
    v && typeof v === 'object' && !('method' in v) && 'card' in v ? { ...(v as object), method: 'card' } : v,
  z.discriminatedUnion('method', [
    z.object({ method: z.literal('card'), card: cardDetails }),
    z.object({ method: z.literal('paypal') }),
  ]),
);

const captureBody = z.object({ paypalOrderId: z.string().trim().min(1).max(64) });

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

/**
 * Оплата заказа; способ выбирает покупатель:
 *  - {method: "card", card: {...}}  — списание сразу, 200 {order, payment};
 *  - {method: "paypal"}             — 202 {paypalOrderId, approvalUrl}: покупатель подтверждает платёж
 *                                     по ссылке, затем клиент вызывает POST /:id/pay/paypal/capture.
 */
ordersRouter.post(
  '/:id/pay',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const orderId = idParam.parse(req.params.id);
    const body = payBody.parse(req.body);

    if (body.method === 'paypal') {
      const checkout = await startPayPalPayment(user, orderId);
      res.status(202).json({ method: 'paypal', ...checkout });
      return;
    }

    sendPayResult(res, await payOrderByCard(user, orderId, body.card));
  }),
);

/** PayPal, шаг 2: покупатель подтвердил платёж — выполнить списание (capture). */
ordersRouter.post(
  '/:id/pay/paypal/capture',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const orderId = idParam.parse(req.params.id);
    const { paypalOrderId } = captureBody.parse(req.body);
    sendPayResult(res, await capturePayPalPayment(user, orderId, paypalOrderId));
  }),
);

function sendPayResult(res: Response, result: PayResult): void {
  if (!result.ok) {
    throw new HttpError(402, 'payment_declined', result.message, {
      method: result.payment.method,
      reason: result.payment.failureReason,
      paymentId: result.payment.id,
    });
  }
  res.json({ order: result.order, payment: result.payment });
}

/**
 * Отмена заказа с возвратом остатков на склад. Оплаченный заказ отменяется через возврат денег
 * тем же способом, которым платили (карта/PayPal); доставленный отменить нельзя.
 * Если провайдер отказал в возврате — 502 refund_failed, заказ остаётся оплаченным.
 */
ordersRouter.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const result = await cancelOrder(currentUser(req), idParam.parse(req.params.id));
    if (!result.ok) {
      throw new HttpError(502, 'refund_failed', `Возврат не выполнен: ${result.message}`, {
        reason: result.reason,
        refundId: result.refundId,
      });
    }
    res.json(result.order);
  }),
);

/** Отметить оплаченный заказ доставленным (только администратор). */
ordersRouter.post(
  '/:id/deliver',
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    res.json(await markDelivered(currentUser(req), idParam.parse(req.params.id)));
  }),
);
