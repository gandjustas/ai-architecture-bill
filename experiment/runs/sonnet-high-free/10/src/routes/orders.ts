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
  refundItems,
  retryReturn,
  ReturnResult,
  startAssembly,
  startPayPalPayment,
} from '../services/orders';
import { deliveryAddressSchema } from '../regions';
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

// Сумма платежа в минорных единицах валюты заказа. Необязательна: без неё платится весь остаток.
// Заказ можно оплачивать частями, в том числе разными способами; больше остатка нельзя (переплата).
const paymentAmount = z.number().int().positive().safe().optional();

// Способ оплаты выбирает покупатель. Для обратной совместимости тело {card: {...}} без method = карта.
const payBody = z.preprocess(
  (v) =>
    v && typeof v === 'object' && !('method' in v) && 'card' in v ? { ...(v as object), method: 'card' } : v,
  z.discriminatedUnion('method', [
    z.object({ method: z.literal('card'), card: cardDetails, amountKopecks: paymentAmount }),
    z.object({ method: z.literal('paypal'), amountKopecks: paymentAmount }),
  ]),
);

// Адрес доставки обязателен: из него берётся регион доставки заказа.
const createBody = z.object({
  deliveryAddress: deliveryAddressSchema,
  promoCode: z.string().trim().max(50).optional(),
});

// Причину отмены обязан указать тот, кто отменяет: она попадает в заказ, возврат и уведомление.
const cancelBody = z.object({ reason: z.string().trim().min(3).max(500) });

// Возврат по позициям: позиции (productId, количество) без повторов и причина (как и при отмене — обязательна:
// она уходит провайдеру и в уведомление покупателю).
const refundBody = z.object({
  items: z
    .array(z.object({ productId: idParam, quantity: z.number().int().positive().max(1_000_000) }))
    .min(1)
    .max(200)
    .refine((items) => new Set(items.map((i) => i.productId)).size === items.length, {
      message: 'Каждый товар можно указать только один раз',
    }),
  reason: z.string().trim().min(3).max(500),
});

const captureBody =z.object({ paypalOrderId: z.string().trim().min(1).max(64) });

/** Заказы (фильтры: status, userId — последний только для сотрудников). */
// Просмотр: покупатель — свои заказы; менеджер и администратор — заказы СВОЕГО региона доставки
// (без региона — пустой список). Поддержке заказы недоступны (403).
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
 * Оформить заказ из корзины (остатки списываются сразу). Тело:
 * {"deliveryAddress": {"region": "Москва", "city": "Москва", "street": "ул. Тверская, 1, кв. 5"},
 *  "promoCode": "SALE20"} — адрес доставки обязателен (регион заказа берётся из него),
 * промокод необязателен; неизвестный код — 422 invalid_promo_code.
 */
ordersRouter.post(
  '/',
  requirePermission('cart:use'),
  asyncHandler(async (req, res) => {
    const { deliveryAddress, promoCode } = createBody.parse(req.body ?? {});
    res.status(201).json(await createOrderFromCart(currentUser(req), deliveryAddress, promoCode));
  }),
);

/**
 * Платёж по заказу; способ выбирает покупатель:
 *  - {method: "card", card: {...}}  — списание сразу, 200 {order, payment};
 *  - {method: "paypal"}             — 202 {paypalOrderId, approvalUrl}: покупатель подтверждает платёж
 *                                     по ссылке, затем клиент вызывает POST /:id/pay/paypal/capture.
 * Необязательное `amountKopecks` — сумма этого платежа (по умолчанию весь остаток). Заказ можно
 * оплачивать несколькими платежами, в том числе разными способами; он считается оплаченным, когда
 * сумма успешных платежей достигла суммы заказа. Сумма больше остатка — 422 overpayment.
 */
ordersRouter.post(
  '/:id/pay',
  requirePermission('orders:own'),
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const orderId = idParam.parse(req.params.id);
    const body = payBody.parse(req.body);

    if (body.method === 'paypal') {
      const checkout = await startPayPalPayment(user, orderId, body.amountKopecks);
      res.status(202).json({ method: 'paypal', ...checkout });
      return;
    }

    sendPayResult(res, await payOrderByCard(user, orderId, body.card, body.amountKopecks));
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
 * Отмена заказа с возвратом остатков на склад. Если по заказу были успешные платежи (полностью или
 * частично оплаченный заказ), возвращаются ВСЕ они, каждый тем же способом, которым платили
 * (карта/PayPal); доставленный отменить нельзя.
 * Если какой-то провайдер отказал (502 refund_failed) или недоступен (502 refund_pending) — заказ
 * не отменяется, выполненные возвраты сохраняются (`details.completedRefundIds`), отмену нужно повторить.
 */
ordersRouter.post(
  '/:id/cancel',
  // Покупатель отменяет свои заказы, администратор — заказы своего региона доставки (чужой регион — 404).
  // Менеджер и поддержка — 403: у них нет права отмены, а значит и права на возврат денег.
  requirePermission('orders:own', 'orders:cancel_any'),
  asyncHandler(async (req, res) => {
    const orderId = idParam.parse(req.params.id);
    const { reason } = cancelBody.parse(req.body);
    const result = await cancelOrder(currentUser(req), orderId, reason);
    if (!result.ok) {
      const first = result.failures[0];
      throw new HttpError(
        502,
        result.pending ? 'refund_pending' : 'refund_failed',
        `Возврат выполнен не полностью (${result.failures.length} из ${result.failures.length + result.completedRefundIds.length}): ` +
          `${first.message}. Заказ не отменён, повторите отмену`,
        { failures: result.failures, completedRefundIds: result.completedRefundIds },
      );
    }
    res.json(result.order);
  }),
);

/**
 * Возврат денег за часть позиций заказа без его отмены (менеджер или администратор, заказ своего региона).
 * Тело: {"items": [{"productId": 5, "quantity": 1}], "reason": "..."}. Ответ 201: {order, refund}.
 * Сумма — стоимость возвращаемых позиций с учётом скидки заказа; по заказу можно сделать несколько
 * возвратов, в сумме не больше оплаченного; позиции возвращаются на склад; при оплате несколькими
 * платежами возврат распределяется по ним. Если провайдер отказал (502 refund_failed / refund_pending),
 * возврат остаётся незавершённым — его нужно повторить (POST /:id/refunds/:returnId/retry).
 */
ordersRouter.post(
  '/:id/refunds',
  requirePermission('refunds:create'),
  asyncHandler(async (req, res) => {
    const { items, reason } = refundBody.parse(req.body);
    const result = await refundItems(currentUser(req), idParam.parse(req.params.id), items, reason);
    sendReturnResult(res, result, 201);
  }),
);

/** Повторить незавершённый возврат по позициям: выполняются только ещё не выполненные платёжные возвраты. */
ordersRouter.post(
  '/:id/refunds/:returnId/retry',
  requirePermission('refunds:create'),
  asyncHandler(async (req, res) => {
    const result = await retryReturn(
      currentUser(req),
      idParam.parse(req.params.id),
      idParam.parse(req.params.returnId),
    );
    sendReturnResult(res, result, 200);
  }),
);

function sendReturnResult(res: Response, result: ReturnResult, successStatus: number): void {
  if (!result.ok) {
    const first = result.failures[0];
    throw new HttpError(
      502,
      result.pending ? 'refund_pending' : 'refund_failed',
      `Возврат по позициям выполнен не полностью (${result.failures.length} из ` +
        `${result.failures.length + result.completedRefundIds.length} платёжных возвратов): ${first.message}. ` +
        `Возврат №${result.returnId} не завершён, повторите его`,
      { returnId: result.returnId, failures: result.failures, completedRefundIds: result.completedRefundIds },
    );
  }
  res.status(successStatus).json({ order: result.order, refund: result.refund });
}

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
