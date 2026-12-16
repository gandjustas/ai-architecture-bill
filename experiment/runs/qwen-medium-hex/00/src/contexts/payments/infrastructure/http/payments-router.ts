import { Router } from 'express';
import { asyncHandler } from '../../../../shared/infrastructure/http/async-handler';
import { currentAuth } from '../../../../shared/infrastructure/http/auth';
import { readObject, readString } from '../../../../shared/infrastructure/http/body';
import { ListOrderPayments } from '../../application/use-cases/list-order-payments';
import { PayOrder } from '../../application/use-cases/pay-order';

export interface PaymentsRouterDeps {
  payOrder: PayOrder;
  listOrderPayments: ListOrderPayments;
}

export function paymentsRouter(deps: PaymentsRouterDeps): Router {
  const router = Router();

  router.post(
    '/orders/:id/pay',
    asyncHandler(async (req, res) => {
      const card = readObject(req.body, 'card');
      const payment = await deps.payOrder.execute({
        orderId: req.params.id,
        userId: currentAuth(req).userId,
        card: {
          number: readString(card, 'number'),
          expiry: readString(card, 'expiry'),
          cvv: readString(card, 'cvv'),
        },
      });
      res.status(payment.status === 'succeeded' ? 201 : 402).json(payment);
    })
  );

  router.get(
    '/orders/:id/payments',
    asyncHandler(async (req, res) => {
      const payments = await deps.listOrderPayments.execute({
        orderId: req.params.id,
        ...currentAuth(req),
      });
      res.json(payments);
    })
  );

  return router;
}
