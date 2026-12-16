import { RequestHandler, Router } from 'express';
import { adminOnly } from '../../../http/middleware';
import {
  CancelOrder,
  Checkout,
  DeliverOrder,
  GetOrder,
  ListOrders,
  RefundOrderItems,
  StartAssembly,
} from '../application/usecases';

export function ordersController(
  deps: {
    checkout: Checkout;
    cancelOrder: CancelOrder;
    deliverOrder: DeliverOrder;
    startAssembly: StartAssembly;
    refundOrderItems: RefundOrderItems;
    listOrders: ListOrders;
    getOrder: GetOrder;
  },
  auth: RequestHandler,
): Router {
  const router = Router();
  router.use(auth);

  router.post('/', async (req, res) => {
    const actor = req.actor!;
    const order = await deps.checkout.execute(actor.userId, req.body ?? {});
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
    res.json(await deps.cancelOrder.execute(actor, req.params.orderId, req.body ?? {}));
  });

  router.post('/:orderId/refund', async (req, res) => {
    const actor = req.actor!;
    res.json(await deps.refundOrderItems.execute(actor, req.params.orderId, req.body ?? {}));
  });

  router.post('/:orderId/start-assembly', adminOnly, async (req, res) => {
    res.json({ order: await deps.startAssembly.execute(req.actor!, String(req.params.orderId)) });
  });

  router.post('/:orderId/deliver', adminOnly, async (req, res) => {
    res.json({ order: await deps.deliverOrder.execute(req.actor!, String(req.params.orderId)) });
  });

  return router;
}
