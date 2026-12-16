import { Router } from 'express';
import { asyncHandler } from '../../../platform/http/asyncHandler';
import { principalOf, requireAuth, requirePermission } from '../../../platform/http/auth';
import { optionalUuidQuery, pageOf, uuidParam } from '../../../platform/http/validation';
import type { CancelOrder } from '../../application/CancelOrder';
import type { MarkOrderDelivered } from '../../application/MarkOrderDelivered';
import type { GetOrder, ListOrders } from '../../application/orderQueries';
import type { PlaceOrder } from '../../application/PlaceOrder';

export function createOrderRouter(useCases: {
  placeOrder: PlaceOrder;
  listOrders: ListOrders;
  getOrder: GetOrder;
  cancelOrder: CancelOrder;
  markOrderDelivered: MarkOrderDelivered;
}): Router {
  const router = Router();
  router.use(requireAuth);

  router.post(
    '/',
    asyncHandler(async (_req, res) => {
      res.status(201).json(await useCases.placeOrder.execute(principalOf(res)));
    }),
  );

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const items = await useCases.listOrders.execute(principalOf(res), {
        page: pageOf(req),
        customerId: optionalUuidQuery(req, 'customerId'),
      });
      res.json({ items });
    }),
  );

  router.get(
    '/:orderId',
    asyncHandler(async (req, res) => {
      res.json(await useCases.getOrder.execute(principalOf(res), uuidParam(req, 'orderId')));
    }),
  );

  /** Отмена до доставки; для оплаченного заказа деньги возвращаются тем же способом оплаты. */
  router.post(
    '/:orderId/cancel',
    asyncHandler(async (req, res) => {
      res.json(await useCases.cancelOrder.execute(principalOf(res), uuidParam(req, 'orderId')));
    }),
  );

  router.post(
    '/:orderId/deliver',
    requirePermission('orders.deliver'),
    asyncHandler(async (req, res) => {
      res.json(await useCases.markOrderDelivered.execute(principalOf(res), uuidParam(req, 'orderId')));
    }),
  );

  return router;
}
