import { RequestHandler, Router } from 'express';
import { asyncHandler, principalOf } from '../../../shared/http/http';
import { asObject, optionalString, requiredInt, requiredString, uuidParam } from '../../../shared/http/validation';
import { AddToCart, GetCart, RemoveFromCart, SetCartItemQuantity } from '../../application/cartUseCases';
import {
  CancelOrder,
  Checkout,
  GetOrder,
  ListOrders,
  MarkOrderDelivered,
  StartOrderAssembly,
} from '../../application/orderUseCases';

export interface OrdersControllerDeps {
  getCart: GetCart;
  addToCart: AddToCart;
  setCartItemQuantity: SetCartItemQuantity;
  removeFromCart: RemoveFromCart;
  checkout: Checkout;
  cancelOrder: CancelOrder;
  startOrderAssembly: StartOrderAssembly;
  markOrderDelivered: MarkOrderDelivered;
  getOrder: GetOrder;
  listOrders: ListOrders;
  auth: RequestHandler;
}

/** HTTP-адаптер корзины и заказов. Монтируется в корень, содержит пути /cart и /orders. */
export function createOrdersRouter(deps: OrdersControllerDeps): Router {
  const router = Router();
  router.use(['/cart', '/orders'], deps.auth);

  // ----- корзина -----
  router.get(
    '/cart',
    asyncHandler(async (_req, res) => {
      res.json(await deps.getCart.execute(principalOf(res)));
    }),
  );

  router.post(
    '/cart/items',
    asyncHandler(async (req, res) => {
      const body = asObject(req.body);
      const cart = await deps.addToCart.execute(principalOf(res), {
        productId: uuidParam(requiredString(body, 'productId'), 'productId'),
        quantity: requiredInt(body, 'quantity'),
      });
      res.status(201).json(cart);
    }),
  );

  router.put(
    '/cart/items/:productId',
    asyncHandler(async (req, res) => {
      const body = asObject(req.body);
      res.json(
        await deps.setCartItemQuantity.execute(principalOf(res), {
          productId: uuidParam(req.params.productId, 'productId'),
          quantity: requiredInt(body, 'quantity'),
        }),
      );
    }),
  );

  router.delete(
    '/cart/items/:productId',
    asyncHandler(async (req, res) => {
      res.json(await deps.removeFromCart.execute(principalOf(res), uuidParam(req.params.productId, 'productId')));
    }),
  );

  // ----- заказы -----
  router.post(
    '/orders',
    asyncHandler(async (req, res) => {
      // Адрес доставки обязателен (из него берётся регион заказа); промокод (например SALE20) - по желанию
      const body = asObject(req.body);
      const address = asObject(body.deliveryAddress, 'deliveryAddress');
      const order = await deps.checkout.execute(principalOf(res), {
        deliveryAddress: {
          region: requiredString(address, 'region'),
          city: requiredString(address, 'city'),
          street: requiredString(address, 'street'),
          building: requiredString(address, 'building'),
          apartment: optionalString(address, 'apartment'),
          postalCode: optionalString(address, 'postalCode'),
        },
        promoCode: optionalString(body, 'promoCode'),
      });
      res.status(201).json(order);
    }),
  );

  router.get(
    '/orders',
    asyncHandler(async (_req, res) => {
      res.json(await deps.listOrders.execute(principalOf(res)));
    }),
  );

  router.get(
    '/orders/:id',
    asyncHandler(async (req, res) => {
      res.json(await deps.getOrder.execute(principalOf(res), uuidParam(req.params.id, 'id')));
    }),
  );

  router.post(
    '/orders/:id/cancel',
    asyncHandler(async (req, res) => {
      const body = asObject(req.body);
      res.json(
        await deps.cancelOrder.execute(principalOf(res), uuidParam(req.params.id, 'id'), {
          reason: requiredString(body, 'reason'),
        }),
      );
    }),
  );

  router.post(
    '/orders/:id/start-assembly',
    asyncHandler(async (req, res) => {
      res.json(await deps.startOrderAssembly.execute(principalOf(res), uuidParam(req.params.id, 'id')));
    }),
  );

  router.post(
    '/orders/:id/deliver',
    asyncHandler(async (req, res) => {
      res.json(await deps.markOrderDelivered.execute(principalOf(res), uuidParam(req.params.id, 'id')));
    }),
  );

  return router;
}
