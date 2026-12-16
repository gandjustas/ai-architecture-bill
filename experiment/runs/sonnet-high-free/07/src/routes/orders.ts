import { Response, Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requirePermission } from '../auth';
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
  startAssembly,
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

const createBody = z.object({ promoCode: z.string().trim().max(50).optional() });

// Причину отмены обязан указать тот, кто отменяет: она попадает в заказ, возврат и уведомление.
const cancelBody = z.object({ reason: z.string().trim().min(3).max(500) });

const captureBody =z.object({ paypalOrderId: z.string().trim().min(1).max(64) });

/** Заказы: покупатель видит свои, администратор — все (фильтры: status, userId). */
// Просмотр: покупатель — свои заказы, менеджер и администратор — все. Поддержке заказы недоступны (403).
ordersRouter.get(
  '/',
  requirePermission('orders:own', 'orders:read_all'),
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const filter = listQuery.parse(req.query);
    res.json(await listOrders(user, filter));
  }),
);

ordersRouter.get(
  '/:id',
  requirePermission('orders:own', 'orders:read_all'),
  asyncHandler(async (req, res) => {
    res.json(await getOrder(currentUser(req), idParam.parse(req.params.id)));
  }),
);

/**
 * Оформить заказ из корзины (остатки списываются сразу). Тело необязательно:
 * {"promoCode": "SALE20"} — промокод; неизвестный код — 422 invalid_promo_code.
 */
ordersRouter.post(
  '/',
  requirePermission('cart:use'),
  asyncHandler(async (req, res) => {
    const { promoCode } = createBody.parse(req.body ?? {});
    res.status(201).json(await createOrderFromCart(currentUser(req), promoCode));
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
  requirePermission('orders:own'),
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
  requirePermission('orders:own'),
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
  // Покупатель отменяет свои заказы, администратор — любые. Менеджер и поддержка — 403:
  // у них нет права отмены, а значит и права на возврат денег.
  requirePermission('orders:own', 'orders:cancel_any'),
  asyncHandler(async (req, res) => {
    const orderId = idParam.parse(req.params.id);
    const { reason } = cancelBody.parse(req.body);
    const result = await cancelOrder(currentUser(req), orderId, reason);
    if (!result.ok) {
      throw new HttpError(502, 'refund_failed', `Возврат не выполнен: ${result.message}`, {
        reason: result.reason,
        refundId: result.refundId,
      });
    }
    res.json(result.order);
  }),
);

/** Начать сборку заказа (администратор): после этого заказ нельзя отменить. */
ordersRouter.post(
  '/:id/start-assembly',
  requirePermission('orders:assemble'),
  asyncHandler(async (req, res) => {
    res.json(await startAssembly(currentUser(req), idParam.parse(req.params.id)));
  }),
);

/** Отметить оплаченный заказ доставленным (только администратор). */
ordersRouter.post(
  '/:id/deliver',
  requirePermission('orders:deliver'),
  asyncHandler(async (req, res) => {
    res.json(await markDelivered(currentUser(req), idParam.parse(req.params.id)));
  }),
);
