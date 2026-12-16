import { RequestHandler, Router } from 'express';
import { ListOrderPayments } from '../application/listOrderPayments';
import { PayOrder } from '../application/payOrder';

export function paymentsController(
  deps: { payOrder: PayOrder; listOrderPayments: ListOrderPayments },
  auth: RequestHandler,
): Router {
  const router = Router();
  router.use(auth);

  router.post('/:orderId/pay', async (req, res) => {
    const actor = req.actor!;
    const result = await deps.payOrder.execute(actor, req.params.orderId, req.body ?? {});
    res.json({ orderStatus: result.orderStatus, payment: result.payment });
  });

  router.get('/:orderId/payments', async (req, res) => {
    const actor = req.actor!;
    res.json({ payments: await deps.listOrderPayments.execute(actor, req.params.orderId) });
  });

  return router;
}
