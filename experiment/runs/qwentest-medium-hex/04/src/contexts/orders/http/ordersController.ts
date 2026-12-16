import { RequestHandler, Router } from 'express';
import { adminOnly } from '../../../http/middleware';
import { CancelOrder, Checkout, DeliverOrder, GetOrder, ListOrders } from '../application/usecases';

export function ordersController(
  deps: {
    checkout: Checkout;
    cancelOrder: CancelOrder;
    deliverOrder: DeliverOrder;
    listOrders: ListOrders;
    getOrder: GetOrder;
  },
  auth: RequestHandler,
): Router {
  const router = Router();
  router.use(auth);

  router.post('/', async (req, res) => {
    const actor = req.actor!;
    const order = await deps.checkout.execute(actor.userId);
    res.status(201).json({ order });
  });

  router.get('/', async (req, res) => {
    const actor = req.actor!;
    res.json({ orders: await deps.listOrders.execute(actor) });
  });

  router.get('/:orderId', async (req, res) => {
    const actor = req.actor!;
    res.json({ order: await deps.getOrder.execute(actor, req.params.orderId) });
  });

  router.post('/:orderId/cancel', async (req, res) => {
    const actor = req.actor!;
    res.json(await deps.cancelOrder.execute(actor, req.params.orderId));
  });

  router.post('/:orderId/deliver', adminOnly, async (req, res) => {
    res.json({ order: await deps.deliverOrder.execute(String(req.params.orderId)) });
  });

  return router;
}
