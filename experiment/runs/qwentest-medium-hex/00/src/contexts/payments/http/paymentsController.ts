import { RequestHandler, Router } from 'express';
import { PayOrder } from '../application/payOrder';

export function paymentsController(payOrder: PayOrder, auth: RequestHandler): Router {
  const router = Router();
  router.use(auth);

  router.post('/:orderId/pay', async (req, res) => {
    const actor = req.actor!;
    const result = await payOrder.execute(actor, req.params.orderId, req.body ?? {});
    res.json({ orderStatus: result.orderStatus, payment: result.payment });
  });

  return router;
}
