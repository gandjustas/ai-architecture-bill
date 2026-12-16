import { RequestHandler, Router } from 'express';
import { asyncHandler, principalOf } from '../../../shared/http/http';
import { asObject, requiredInt, requiredString, uuidParam } from '../../../shared/http/validation';
import { GetPayment, PayOrder } from '../../application/PayOrder';

export interface PaymentsControllerDeps {
  payOrder: PayOrder;
  getPayment: GetPayment;
  auth: RequestHandler;
}

/** HTTP-адаптер платежей. Отклонённый платёж отдаётся со статусом 402. */
export function createPaymentsRouter(deps: PaymentsControllerDeps): Router {
  const router = Router();
  router.use(deps.auth);

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const body = asObject(req.body);
      const card = asObject(body.card, 'card');
      const payment = await deps.payOrder.execute(principalOf(res), {
        orderId: uuidParam(requiredString(body, 'orderId'), 'orderId'),
        card: {
          number: requiredString(card, 'number'),
          expMonth: requiredInt(card, 'expMonth'),
          expYear: requiredInt(card, 'expYear'),
          cvc: requiredString(card, 'cvc'),
        },
      });
      res.status(payment.status === 'SUCCEEDED' ? 201 : 402).json(payment);
    }),
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      res.json(await deps.getPayment.execute(principalOf(res), uuidParam(req.params.id, 'id')));
    }),
  );

  return router;
}
