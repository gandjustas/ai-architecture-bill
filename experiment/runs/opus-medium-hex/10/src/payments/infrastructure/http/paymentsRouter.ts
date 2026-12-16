import { RequestHandler, Router } from 'express';
import { ValidationError } from '../../../shared/domain/errors';
import { actorOf, asyncHandler } from '../../../shared/infrastructure/http/http';
import { Body, bodyOf, objectValue, optionalMoney, requireInt, requireString } from '../../../shared/infrastructure/http/input';
import {
  CapturePayPalPayment,
  ListOrderPayments,
  ListOrderRefunds,
  PayByCard,
  PaymentView,
  StartPayPalPayment,
} from '../../application/useCases';

export interface PaymentsHttpDeps {
  payByCard: PayByCard;
  startPayPalPayment: StartPayPalPayment;
  capturePayPalPayment: CapturePayPalPayment;
  listOrderPayments: ListOrderPayments;
  listOrderRefunds: ListOrderRefunds;
  requireAuth: RequestHandler;
  /** Базовый публичный URL сервиса — для ссылок возврата из PayPal по умолчанию. */
  publicBaseUrl: string;
}

export function paymentsRouter(deps: PaymentsHttpDeps): Router {
  const router = Router();

  /**
   * Покупатель выбирает способ оплаты полем `method`:
   *   { "method": "card",   "card": { "number", "expMonth", "expYear", "cvc", "holder" } }
   *   { "method": "paypal", "returnUrl"?: string, "cancelUrl"?: string }
   * Необязательное `amount: { amountMinor, currency }` — часть оплаты (не больше остатка);
   * без него списывается весь остаток. Заказ можно оплатить несколькими платежами
   * разными способами.
   * Для card ответ — завершённый платёж; для paypal — платёж PENDING с approvalUrl.
   */
  router.post(
    '/orders/:id/payment',
    deps.requireAuth,
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const actor = actorOf(res);
      const orderId = req.params.id;
      const method = body.method ?? 'card';
      const amount = optionalMoney(body, 'amount');
      let payment: PaymentView;
      switch (method) {
        case 'card':
          payment = await deps.payByCard.execute(actor, orderId, parseCard(objectValue(body.card, 'card')), amount);
          break;
        case 'paypal': {
          const fallback = `${deps.publicBaseUrl}/orders/${encodeURIComponent(orderId)}`;
          payment = await deps.startPayPalPayment.execute(actor, orderId, {
            returnUrl: optionalUrl(body, 'returnUrl') ?? `${fallback}?paypal=return`,
            cancelUrl: optionalUrl(body, 'cancelUrl') ?? `${fallback}?paypal=cancel`,
          }, amount);
          break;
        }
        default:
          throw new ValidationError('Поле «method» должно быть card или paypal', 'UNSUPPORTED_PAYMENT_METHOD');
      }
      res.status(201).json(payment);
    }),
  );

  /** Вызывается после того, как покупатель подтвердил оплату на стороне PayPal. */
  router.post(
    '/payments/:id/paypal/capture',
    deps.requireAuth,
    asyncHandler(async (req, res) => {
      res.json(await deps.capturePayPalPayment.execute(actorOf(res), req.params.id));
    }),
  );

  router.get(
    '/orders/:id/payments',
    deps.requireAuth,
    asyncHandler(async (req, res) => {
      res.json(await deps.listOrderPayments.execute(actorOf(res), req.params.id));
    }),
  );

  router.get(
    '/orders/:id/refunds',
    deps.requireAuth,
    asyncHandler(async (req, res) => {
      res.json(await deps.listOrderRefunds.execute(actorOf(res), req.params.id));
    }),
  );

  return router;
}

function parseCard(card: Body) {
  return {
    number: requireString(card, 'number'),
    expMonth: requireInt(card, 'expMonth'),
    expYear: requireInt(card, 'expYear'),
    cvc: requireString(card, 'cvc'),
    holder: requireString(card, 'holder'),
  };
}

function optionalUrl(body: Body, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^https?:\/\/\S+$/.test(value) || value.length > 2000) {
    throw new ValidationError(`Поле «${key}» должно быть http(s)-ссылкой`);
  }
  return value;
}
