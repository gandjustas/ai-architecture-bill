import { Router } from 'express';
import { asyncHandler } from '../../lib/asyncHandler';
import { HttpError } from '../../lib/errors';
import { Region } from '../../lib/regions';
import {
  parseId,
  parseQueryInt,
  requireBody,
  getString,
  optionalBody,
  getOptionalString,
  getOptionalInteger,
} from '../../lib/validate';
import {
  cancelOrder,
  capturePaypalPayment,
  checkout,
  createPaypalPayment,
  getOrderForActor,
  listOrders,
  markOrderDelivered,
  OrderStatus,
  parseDeliveryAddress,
  parseRefundItems,
  payOrder,
  refundOrderItems,
  startPacking,
} from './order.service';
import { isStaff, Role } from '../auth/auth.service';
import { requireAdmin, requireRoles } from '../../middleware/auth';

const ORDER_STATUSES: OrderStatus[] = [
  'pending_payment',
  'paid',
  'delivered',
  'cancelled',
];

export const orderRouter = Router();

function parseStatus(raw: unknown): OrderStatus | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !ORDER_STATUSES.includes(raw as OrderStatus)) {
    throw new HttpError(
      400,
      `Параметр "status" должен быть одним из: ${ORDER_STATUSES.join(', ')}`,
    );
  }
  return raw as OrderStatus;
}

function actor(req: { user?: { id: number; role: Role; region: Region } }) {
  return { id: req.user!.id, role: req.user!.role, region: req.user!.region };
}

/** Оформление заказа из корзины (списание остатков). Обязателен адрес
 *  доставки (регион заказа берётся из него); опционально — промокод. */
orderRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const body = optionalBody(req.body);
    const promoCode = getOptionalString(body, 'promoCode', { min: 1, max: 64 })?.toUpperCase();
    const deliveryAddress = parseDeliveryAddress(body.deliveryAddress);
    res.status(201).json(await checkout(req.user!.id, { promoCode, deliveryAddress }));
  }),
);

/** Список заказов: покупатель и поддержка видят только свои; менеджер и админ —
 *  заказы своего региона (опционально с фильтром по пользователю). */
orderRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const status = parseStatus(req.query.status);
    const limit = parseQueryInt(req.query.limit, 'limit', { min: 1, max: 100, default: 20 });
    const offset = parseQueryInt(req.query.offset, 'offset', { min: 0, default: 0 });

    const user = req.user!;
    let userId: number | null;
    let region: Region | null = null;
    if (isStaff(user.role) && user.role !== 'support') {
      // manager/admin: все заказы своего региона
      region = user.region;
      userId = req.query.userId === undefined ? null : parseId(req.query.userId, 'userId');
    } else {
      // покупатель и поддержка: только свои заказы
      if (req.query.userId !== undefined && Number(req.query.userId) !== user.id) {
        throw new HttpError(403, 'Можно просматривать только свои заказы');
      }
      userId = user.id;
    }

    res.json(await listOrders({ userId, region, status, limit, offset }));
  }),
);

function orderId(req: { params: Record<string, string> }): number {
  return parseId(req.params.id, 'id заказа');
}

orderRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    res.json(await getOrderForActor(orderId(req), actor(req)));
  }),
);

/** Оплата картой, в том числе частичная: `{card..., amountMinor?}`.
 *  Без amountMinor платёж закрывает весь остаток. Переплата запрещена. */
orderRouter.post(
  '/:id/pay',
  asyncHandler(async (req, res) => {
    const body = requireBody(req.body);
    const card = {
      number: getString(body, 'number', { min: 12, max: 25 }),
      holder: getString(body, 'holder', { min: 2, max: 100 }),
      expiry: getString(body, 'expiry', { min: 5, max: 5 }),
      cvc: getString(body, 'cvc', { min: 3, max: 4 }),
    };
    const amountMinor = getOptionalInteger(body, 'amountMinor', { min: 1 }) ?? null;
    const result = await payOrder(orderId(req), actor(req), card, amountMinor);
    // 402 Payment Required — шлюз отклонил платёж; заказ остаётся неоплаченным.
    if (result.payment.status === 'failed') {
      res.status(402).json(result);
      return;
    }
    res.json(result);
  }),
);

/**
 * PayPal, шаг 1 (create): создаёт сессию платежа на стороне «PayPal» и
 * возвращает ссылку для подтверждения. Опционально `{amountMinor}` —
 * частичная оплата; по умолчанию сессия на весь остаток.
 */
orderRouter.post(
  '/:id/paypal',
  asyncHandler(async (req, res) => {
    const body = optionalBody(req.body);
    const amountMinor = getOptionalInteger(body, 'amountMinor', { min: 1 }) ?? null;
    res
      .status(201)
      .json(await createPaypalPayment(orderId(req), actor(req), amountMinor));
  }),
);

/** PayPal, шаг 3 (capture): завершает подтверждённый покупателем платёж. */
orderRouter.post(
  '/:id/paypal/capture',
  asyncHandler(async (req, res) => {
    const result = await capturePaypalPayment(orderId(req), actor(req));
    if (result.payment.status === 'failed') {
      res.status(402).json(result);
      return;
    }
    res.json(result);
  }),
);

/** Отмена заказа (только пока не начата сборка). Причина обязательна —
 *  попадает в refund и в уведомление покупателю. */
orderRouter.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const body = requireBody(req.body);
    const reason = getString(body, 'reason', { min: 3, max: 500 });
    res.json(await cancelOrder(orderId(req), actor(req), reason));
  }),
);

/** Частичный возврат денег за позиции заказа без его отмены.
 *  Доступно менеджеру и администратору региона заказа. Тело:
 *  `{"items":[{"orderItemId":1,"quantity":1}],"reason":"..."}`. */
orderRouter.post(
  '/:id/refund',
  requireRoles('manager', 'admin'),
  asyncHandler(async (req, res) => {
    const body = requireBody(req.body);
    const reason = getString(body, 'reason', { min: 3, max: 500 });
    const items = parseRefundItems(body.items);
    res.json(await refundOrderItems(orderId(req), actor(req), items, reason));
  }),
);

/** Начало сборки заказа (manager или admin). После начала сборки отменить
 *  заказ нельзя ни покупателю, ни администратору. */
orderRouter.post(
  '/:id/packing',
  requireRoles('manager', 'admin'),
  asyncHandler(async (req, res) => {
    res.json(await startPacking(orderId(req), actor(req)));
  }),
);

/** Отметка доставки (только администратор). После доставки отмена невозможна. */
orderRouter.post(
  '/:id/deliver',
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await markOrderDelivered(orderId(req), actor(req)));
  }),
);
