import { RequestHandler, Router } from 'express';
import { actorOf, asyncHandler } from '../../../shared/infrastructure/http/http';
import { bodyOf, objectValue, requireInt, requireString } from '../../../shared/infrastructure/http/input';
import { ListOrderPayments, PayForOrder } from '../../application/useCases';

export interface PaymentsHttpDeps {
  payForOrder: PayForOrder;
  listOrderPayments: ListOrderPayments;
  requireAuth: RequestHandler;
}

export function paymentsRouter(deps: PaymentsHttpDeps): Router {
  const router = Router();

  /** Тело: { "card": { "number", "expMonth", "expYear", "cvc", "holder" } } */
  router.post(
    '/orders/:id/payment',
    deps.requireAuth,
    asyncHandler(async (req, res) => {
      const card = objectValue(bodyOf(req).card, 'card');
      const payment = await deps.payForOrder.execute(actorOf(res), req.params.id, {
        number: requireString(card, 'number'),
        expMonth: requireInt(card, 'expMonth'),
        expYear: requireInt(card, 'expYear'),
        cvc: requireString(card, 'cvc'),
        holder: requireString(card, 'holder'),
      });
      res.status(201).json(payment);
    }),
  );

  router.get(
    '/orders/:id/payments',
    deps.requireAuth,
    asyncHandler(async (req, res) => {
      res.json(await deps.listOrderPayments.execute(actorOf(res), req.params.id));
    }),
  );

  return router;
}
