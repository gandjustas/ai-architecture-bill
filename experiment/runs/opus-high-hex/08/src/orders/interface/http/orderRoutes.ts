import { Router } from 'express';
import { asyncHandler } from '../../../platform/http/asyncHandler';
import { principalOf, requireAuth, requirePermission } from '../../../platform/http/auth';
import {
  bodyOf,
  optionalString,
  optionalUuidQuery,
  pageOf,
  requireString,
  uuidParam,
} from '../../../platform/http/validation';
import type { CancelOrder } from '../../application/CancelOrder';
import type { MarkOrderDelivered } from '../../application/MarkOrderDelivered';
import type { GetOrder, ListOrders } from '../../application/orderQueries';
import type { PlaceOrder } from '../../application/PlaceOrder';
import type { StartOrderAssembly } from '../../application/StartOrderAssembly';

export function createOrderRouter(useCases: {
  placeOrder: PlaceOrder;
  listOrders: ListOrders;
  getOrder: GetOrder;
  cancelOrder: CancelOrder;
  startOrderAssembly: StartOrderAssembly;
  markOrderDelivered: MarkOrderDelivered;
}): Router {
  const router = Router();
  router.use(requireAuth);

  /** POST /orders { promoCode? } — оформить заказ из корзины; промокод даёт скидку (SALE20 — 20%). */
  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const body = req.body === undefined || req.body === null ? {} : bodyOf(req);
      res
        .status(201)
        .json(await useCases.placeOrder.execute(principalOf(res), { promoCode: optionalString(body, 'promoCode') }));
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

  /**
   * POST /orders/:orderId/cancel { reason } — отмена до начала сборки с обязательной причиной;
   * для оплаченного заказа деньги возвращаются тем же способом оплаты.
   */
  router.post(
    '/:orderId/cancel',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      res.json(
        await useCases.cancelOrder.execute(principalOf(res), {
          orderId: uuidParam(req, 'orderId'),
          reason: requireString(body, 'reason'),
        }),
      );
    }),
  );

  /** POST /orders/:orderId/assembly — начать сборку; после этого заказ нельзя отменить. */
  router.post(
    '/:orderId/assembly',
    requirePermission('orders.assemble'),
    asyncHandler(async (req, res) => {
      res.json(await useCases.startOrderAssembly.execute(principalOf(res), uuidParam(req, 'orderId')));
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
