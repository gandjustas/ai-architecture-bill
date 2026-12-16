import { Router } from 'express';
import { Order } from '../../contexts/orders/domain/order';
import { HttpDeps } from '../deps';
import { asyncHandler, requireAuth } from '../middleware';

function toOrderView(order: Order) {
  return {
    id: order.id,
    userId: order.userId,
    status: order.status,
    currency: order.currency,
    deliveryRegion: order.deliveryRegion,
    deliveryAddress: order.deliveryAddress,
    subtotalMinorUnits: order.subtotalMinorUnits,
    discount:
      order.discountPercent > 0
        ? {
            percent: order.discountPercent,
            amountMinorUnits: order.discountMinorUnits,
            source: order.discountSource,
          }
        : null,
    totalMinorUnits: order.totalMinorUnits,
    assemblyStarted: order.assemblyStarted,
    cancellationReason: order.cancellationReason,
    createdAt: order.createdAt.toISOString(),
    items: order.items.map((item) => ({
      productId: item.productId,
      title: item.title,
      unitPriceMinorUnits: item.unitPriceMinorUnits,
      quantity: item.quantity,
    })),
  };
}

export function ordersRouter(deps: HttpDeps): Router {
  const router = Router();
  router.use(requireAuth(deps.authenticate));

  router.post(
    '/orders',
    asyncHandler(async (req, res) => {
      const order = await deps.checkout.execute(req.actor!, {
        promoCode: req.body?.promoCode,
        deliveryAddress: req.body?.deliveryAddress,
      });
      res.status(201).json({ order: toOrderView(order) });
    }),
  );

  router.get(
    '/orders',
    asyncHandler(async (req, res) => {
      const orders = await deps.listOrders.execute(req.actor!);
      res.status(200).json({ orders: orders.map(toOrderView) });
    }),
  );

  router.get(
    '/orders/:id',
    asyncHandler(async (req, res) => {
      const order = await deps.getOrder.execute(req.actor!, req.params.id);
      res.status(200).json({ order: toOrderView(order) });
    }),
  );

  router.post(
    '/orders/:id/cancel',
    asyncHandler(async (req, res) => {
      const order = await deps.cancelOrder.execute(req.actor!, req.params.id, req.body?.reason);
      res.status(200).json({ order: toOrderView(order) });
    }),
  );

  router.post(
    '/orders/:id/assembly-start',
    asyncHandler(async (req, res) => {
      const order = await deps.startOrderAssembly.execute(req.actor!, req.params.id);
      res.status(200).json({ order: toOrderView(order) });
    }),
  );

  router.post(
    '/orders/:id/deliver',
    asyncHandler(async (req, res) => {
      const order = await deps.markOrderDelivered.execute(req.actor!, req.params.id);
      res.status(200).json({ order: toOrderView(order) });
    }),
  );

  return router;
}
