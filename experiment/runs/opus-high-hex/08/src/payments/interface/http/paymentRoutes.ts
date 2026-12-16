import { Router, type Request } from 'express';
import { ValidationError } from '../../../shared/domain/errors';
import { asyncHandler } from '../../../platform/http/asyncHandler';
import { principalOf, requireAuth } from '../../../platform/http/auth';
import {
  asObject,
  bodyOf,
  optionalInteger,
  optionalString,
  optionalUuidQuery,
  pageOf,
  requireInteger,
  requireString,
  requireUuid,
  uuidParam,
  type JsonObject,
} from '../../../platform/http/validation';
import type { CapturePayPalPayment } from '../../application/CapturePayPalPayment';
import type { PaymentDto } from '../../application/dto';
import type { GetPayment, ListPayments } from '../../application/GetPayment';
import type { PaymentMethodInput, PayOrder } from '../../application/PayOrder';

/** Разбор способа оплаты из тела запроса. Без поля method считается картой (обратная совместимость). */
function paymentMethodOf(body: JsonObject): PaymentMethodInput {
  const method = body.method ?? 'card';
  if (method === 'paypal') {
    return { type: 'paypal' };
  }
  if (method === 'card') {
    const card = asObject(body.card, 'Field "card"');
    return {
      type: 'card',
      card: {
        number: requireString(card, 'number'),
        expMonth: requireInteger(card, 'expMonth'),
        expYear: requireInteger(card, 'expYear'),
        cvc: requireString(card, 'cvc'),
        holderName: optionalString(card, 'holderName'),
      },
    };
  }
  throw new ValidationError('Field "method" must be "card" or "paypal"', 'UNSUPPORTED_PAYMENT_METHOD');
}

/** 201 — платёж создан (успешен или ждёт подтверждения в PayPal), 402 — отклонён. */
function statusFor(payment: PaymentDto, created: boolean): number {
  if (payment.status === 'declined') return 402;
  return created ? 201 : 200;
}

export function createPaymentRouter(useCases: {
  payOrder: PayOrder;
  capturePayPalPayment: CapturePayPalPayment;
  getPayment: GetPayment;
  listPayments: ListPayments;
}): Router {
  const router = Router();
  router.use(requireAuth);

  /**
   * POST /payments
   *   { orderId, method: "card", card: { number, expMonth, expYear, cvc, holderName? } }
   *   { orderId, method: "paypal" }  -> status "pending", nextAction.url — страница подтверждения PayPal
   * Необязательное amountMinor — часть суммы заказа (оплата частями); без него оплачивается весь остаток.
   * Сумма больше остатка — 409 PAYMENT_EXCEEDS_OUTSTANDING.
   */
  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const payment = await useCases.payOrder.execute(principalOf(res), {
        orderId: requireUuid(body, 'orderId'),
        method: paymentMethodOf(body),
        amountMinor: optionalInteger(body, 'amountMinor'),
      });
      res.status(statusFor(payment, true)).json(payment);
    }),
  );

  /** POST /payments/:paymentId/capture — завершить PayPal-платёж после возврата покупателя из PayPal. */
  router.post(
    '/:paymentId/capture',
    asyncHandler(async (req: Request, res) => {
      const payment = await useCases.capturePayPalPayment.execute(principalOf(res), uuidParam(req, 'paymentId'));
      res.status(statusFor(payment, false)).json(payment);
    }),
  );

  /** GET /payments?orderId&customerId&limit&offset — свои платежи; поддержке и администратору — все. */
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const items = await useCases.listPayments.execute(principalOf(res), {
        page: pageOf(req),
        orderId: optionalUuidQuery(req, 'orderId'),
        customerId: optionalUuidQuery(req, 'customerId'),
      });
      res.json({ items });
    }),
  );

  router.get(
    '/:paymentId',
    asyncHandler(async (req, res) => {
      res.json(await useCases.getPayment.execute(principalOf(res), uuidParam(req, 'paymentId')));
    }),
  );

  return router;
}
