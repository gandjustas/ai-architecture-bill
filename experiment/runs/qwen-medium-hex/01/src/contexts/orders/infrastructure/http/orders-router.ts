import { Router } from 'express';
import { asyncHandler } from '../../../../shared/infrastructure/http/async-handler';
import { currentAuth } from '../../../../shared/infrastructure/http/auth';
import { CancelOrder } from '../../application/use-cases/cancel-order';
import { Checkout } from '../../application/use-cases/checkout';
import { GetOrder } from '../../application/use-cases/get-order';
import { ListOrders } from '../../application/use-cases/list-orders';

export interface OrdersRouterDeps {
  checkout: Checkout;
  listOrders: ListOrders;
  getOrder: GetOrder;
  cancelOrder: CancelOrder;
}

export function ordersRouter(deps: OrdersRouterDeps): Router {
  const router = Router();

  router.post(
    '/orders',
    asyncHandler(async (req, res) => {
      const order = await deps.checkout.execute({ userId: currentAuth(req).userId });
      res.status(201).json(order);
    })
  );

  router.get(
    '/orders',
    asyncHandler(async (req, res) => {
      res.json(await deps.listOrders.execute(currentAuth(req)));
    })
  );

  router.get(
    '/orders/:id',
    asyncHandler(async (req, res) => {
      const order = await deps.getOrder.execute({
        orderId: req.params.id,
        ...currentAuth(req),
      });
      res.json(order);
    })
  );

  router.post(
    '/orders/:id/cancel',
    asyncHandler(async (req, res) => {
      const order = await deps.cancelOrder.execute({
        orderId: req.params.id,
        ...currentAuth(req),
      });
      res.json(order);
    })
  );

  return router;
}
