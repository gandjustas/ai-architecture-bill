import { RequestHandler, Router } from 'express';
import { asyncHandler } from '../../../../shared/infrastructure/http/async-handler';
import { currentAuth } from '../../../../shared/infrastructure/http/auth';
import {
  readBody,
  readObject,
  readOptionalString,
  readString,
} from '../../../../shared/infrastructure/http/body';
import { CancelOrder } from '../../application/use-cases/cancel-order';
import { Checkout } from '../../application/use-cases/checkout';
import { GetOrder } from '../../application/use-cases/get-order';
import { ListOrders } from '../../application/use-cases/list-orders';
import { MarkOrderDelivered } from '../../application/use-cases/mark-order-delivered';
import { StartOrderAssembly } from '../../application/use-cases/start-order-assembly';

export interface OrdersRouterDeps {
  checkout: Checkout;
  listOrders: ListOrders;
  getOrder: GetOrder;
  cancelOrder: CancelOrder;
  markOrderDelivered: MarkOrderDelivered;
  startOrderAssembly: StartOrderAssembly;
  requireAdmin: RequestHandler;
  requireManagerOrAdmin: RequestHandler;
}

export function ordersRouter(deps: OrdersRouterDeps): Router {
  const router = Router();

  router.post(
    '/orders',
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      const address = readObject(body, 'deliveryAddress');
      const order = await deps.checkout.execute({
        userId: currentAuth(req).userId,
        promoCode: readOptionalString(body, 'promoCode'),
        deliveryAddress: {
          region: readString(address, 'region'),
          city: readString(address, 'city'),
          street: readString(address, 'street'),
        },
      });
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
    '/orders/:id/deliver',
    deps.requireAdmin,
    asyncHandler(async (req, res) => {
      const order = await deps.markOrderDelivered.execute(req.params.id);
      res.json(order);
    })
  );

  router.post(
    '/orders/:id/start-assembly',
    deps.requireManagerOrAdmin,
    asyncHandler(async (req, res) => {
      const order = await deps.startOrderAssembly.execute(req.params.id);
      res.json(order);
    })
  );

  router.post(
    '/orders/:id/cancel',
    asyncHandler(async (req, res) => {
      const order = await deps.cancelOrder.execute({
        orderId: req.params.id,
        reason: readString(readBody(req.body), 'reason'),
        ...currentAuth(req),
      });
      res.json(order);
    })
  );

  return router;
}
