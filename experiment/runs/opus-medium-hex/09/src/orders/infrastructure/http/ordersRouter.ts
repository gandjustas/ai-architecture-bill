import { RequestHandler, Router } from 'express';
import { actorOf, asyncHandler, requirePermission } from '../../../shared/infrastructure/http/http';
import { bodyOf, objectValue, optionalInt, optionalString, requireInt, requireString } from '../../../shared/infrastructure/http/input';
import { AddItemToCart, ChangeCartItemQuantity, ClearCart, GetCart, RemoveItemFromCart } from '../../application/cartUseCases';
import {
  CancelOrder,
  GetOrder,
  ListOrders,
  MarkOrderDelivered,
  PlaceOrder,
  StartOrderAssembly,
} from '../../application/orderUseCases';

export interface OrdersHttpDeps {
  getCart: GetCart;
  addItemToCart: AddItemToCart;
  changeCartItemQuantity: ChangeCartItemQuantity;
  removeItemFromCart: RemoveItemFromCart;
  clearCart: ClearCart;
  placeOrder: PlaceOrder;
  cancelOrder: CancelOrder;
  startOrderAssembly: StartOrderAssembly;
  markOrderDelivered: MarkOrderDelivered;
  listOrders: ListOrders;
  getOrder: GetOrder;
  requireAuth: RequestHandler;
}

export function ordersRouter(deps: OrdersHttpDeps): Router {
  const router = Router();
  router.use(['/cart', '/orders'], deps.requireAuth);

  // --- Корзина ---------------------------------------------------------
  router.get(
    '/cart',
    asyncHandler(async (_req, res) => {
      res.json(await deps.getCart.execute(actorOf(res)));
    }),
  );

  router.post(
    '/cart/items',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const quantity = optionalInt(body, 'quantity') ?? 1;
      res.json(await deps.addItemToCart.execute(actorOf(res), requireString(body, 'productId'), quantity));
    }),
  );

  router.put(
    '/cart/items/:productId',
    asyncHandler(async (req, res) => {
      const quantity = requireInt(bodyOf(req), 'quantity');
      res.json(await deps.changeCartItemQuantity.execute(actorOf(res), req.params.productId, quantity));
    }),
  );

  router.delete(
    '/cart/items/:productId',
    asyncHandler(async (req, res) => {
      res.json(await deps.removeItemFromCart.execute(actorOf(res), req.params.productId));
    }),
  );

  router.delete(
    '/cart',
    asyncHandler(async (_req, res) => {
      await deps.clearCart.execute(actorOf(res));
      res.status(204).end();
    }),
  );

  // --- Заказы ----------------------------------------------------------
  /**
   * Оформление из корзины:
   *   { "deliveryAddress": { "region", "city", "street", "postalCode"? }, "promoCode"? }
   * Регион из адреса становится регионом доставки заказа.
   */
  router.post(
    '/orders',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const address = objectValue(body.deliveryAddress, 'deliveryAddress');
      res.status(201).json(
        await deps.placeOrder.execute(actorOf(res), {
          deliveryAddress: {
            region: address.region,
            city: address.city,
            street: address.street,
            postalCode: address.postalCode,
          },
          promoCode: optionalString(body, 'promoCode'),
        }),
      );
    }),
  );

  router.get(
    '/orders',
    asyncHandler(async (_req, res) => {
      res.json(await deps.listOrders.execute(actorOf(res)));
    }),
  );

  router.get(
    '/orders/:id',
    asyncHandler(async (req, res) => {
      res.json(await deps.getOrder.execute(actorOf(res), req.params.id));
    }),
  );

  /**
   * Отмена, пока не началась сборка; `{ reason }` обязателен.
   * Для оплаченного заказа деньги возвращаются тем же способом.
   */
  router.post(
    '/orders/:id/cancel',
    asyncHandler(async (req, res) => {
      const reason = requireString(bodyOf(req), 'reason');
      res.json(await deps.cancelOrder.execute(actorOf(res), req.params.id, reason));
    }),
  );

  router.post(
    '/orders/:id/assembly',
    requirePermission('orders.start_assembly'),
    asyncHandler(async (req, res) => {
      res.json(await deps.startOrderAssembly.execute(actorOf(res), req.params.id));
    }),
  );

  router.post(
    '/orders/:id/deliver',
    requirePermission('orders.mark_delivered'),
    asyncHandler(async (req, res) => {
      res.json(await deps.markOrderDelivered.execute(actorOf(res), req.params.id));
    }),
  );

  return router;
}
