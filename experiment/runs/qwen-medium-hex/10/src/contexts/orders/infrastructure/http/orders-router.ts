import { RequestHandler, Router } from 'express';
import { ValidationError } from '../../../../shared/domain/errors';
import { asyncHandler } from '../../../../shared/infrastructure/http/async-handler';
import { currentAuth } from '../../../../shared/infrastructure/http/auth';
import {
  readBody,
  readObject,
  readOptionalString,
  readPositiveInt,
  readString,
} from '../../../../shared/infrastructure/http/body';
import { CancelOrder } from '../../application/use-cases/cancel-order';
import { Checkout } from '../../application/use-cases/checkout';
import { GetOrder } from '../../application/use-cases/get-order';
import { ListOrders } from '../../application/use-cases/list-orders';
import { MarkOrderDelivered } from '../../application/use-cases/mark-order-delivered';
import { StartOrderAssembly } from '../../application/use-cases/start-order-assembly';
import { RefundOrderItems } from '../../application/use-cases/refund-order-items';

export interface OrdersRouterDeps {
  checkout: Checkout;
  listOrders: ListOrders;
  getOrder: GetOrder;
  cancelOrder: CancelOrder;
  markOrderDelivered: MarkOrderDelivered;
  startOrderAssembly: StartOrderAssembly;
  refundOrderItems: RefundOrderItems;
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
    '/orders/:id/refund-items',
    deps.requireManagerOrAdmin,
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      const rawItems = body.items;
      if (!Array.isArray(rawItems) || rawItems.length === 0) {
        throw new ValidationError('Field "items" must be a non-empty array');
      }
      const items = rawItems.map((raw) => {
        const item = readBody(raw);
        return {
          productId: readString(item, 'productId'),
          quantity: readPositiveInt(item, 'quantity'),
        };
      });
      const result = await deps.refundOrderItems.execute({
        orderId: req.params.id,
        items,
        reason: readString(body, 'reason'),
        ...currentAuth(req),
      });
      res.status(201).json(result);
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
