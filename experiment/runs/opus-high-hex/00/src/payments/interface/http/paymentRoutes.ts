import { Router } from 'express';
import { asyncHandler } from '../../../platform/http/asyncHandler';
import { principalOf, requireAuth } from '../../../platform/http/auth';
import { asObject, bodyOf, optionalString, requireInteger, requireString, requireUuid } from '../../../platform/http/validation';
import type { PayOrder } from '../../application/PayOrder';

export function createPaymentRouter(useCases: { payOrder: PayOrder }): Router {
  const router = Router();
  router.use(requireAuth);

  /**
   * POST /payments { orderId, card: { number, expMonth, expYear, cvc, holderName? } }
   * 201 — платёж прошёл, 402 — шлюз отклонил платёж (тело содержит причину).
   */
  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const card = asObject(body.card, 'Field "card"');
      const payment = await useCases.payOrder.execute(principalOf(res), {
        orderId: requireUuid(body, 'orderId'),
        card: {
          number: requireString(card, 'number'),
          expMonth: requireInteger(card, 'expMonth'),
          expYear: requireInteger(card, 'expYear'),
          cvc: requireString(card, 'cvc'),
          holderName: optionalString(card, 'holderName'),
        },
      });
      res.status(payment.status === 'succeeded' ? 201 : 402).json(payment);
    }),
  );

  return router;
}
