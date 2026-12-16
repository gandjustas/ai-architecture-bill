import { Router, type RequestHandler } from 'express';
import { currentActor, param, requireRole } from '../../shared/http/auth';
import { Body } from '../../shared/http/body';
import type {
  AddToCart,
  CancelOrder,
  ClearCart,
  GetCart,
  GetOrder,
  ListOrders,
  MarkOrderDelivered,
  StartOrderAssembly,
  PlaceOrder,
  RemoveFromCart,
  ReturnOrderItems,
  UpdateCartItem,
} from '../application';

export interface OrdersHttpDeps {
  getCart: GetCart;
  addToCart: AddToCart;
  updateCartItem: UpdateCartItem;
  removeFromCart: RemoveFromCart;
  clearCart: ClearCart;
  placeOrder: PlaceOrder;
  cancelOrder: CancelOrder;
  returnOrderItems: ReturnOrderItems;
  markOrderDelivered: MarkOrderDelivered;
  startOrderAssembly: StartOrderAssembly;
  listOrders: ListOrders;
  getOrder: GetOrder;
  requireAuth: RequestHandler;
}

export function ordersRouter(deps: OrdersHttpDeps): Router {
  const router = Router();
  const auth = deps.requireAuth;

  router.get('/cart', auth, async (_req, res) => {
    res.json(await deps.getCart.execute(currentActor(res)));
  });

  router.post('/cart/items', auth, async (req, res) => {
    const body = new Body(req.body);
    res.json(await deps.addToCart.execute(currentActor(res), body.string('productId'), body.integer('quantity')));
  });

  router.put('/cart/items/:productId', auth, async (req, res) => {
    const body = new Body(req.body);
    res.json(await deps.updateCartItem.execute(currentActor(res), param(req, 'productId'), body.integer('quantity')));
  });

  router.delete('/cart/items/:productId', auth, async (req, res) => {
    res.json(await deps.removeFromCart.execute(currentActor(res), param(req, 'productId')));
  });

  router.delete('/cart', auth, async (_req, res) => {
    res.json(await deps.clearCart.execute(currentActor(res)));
  });

  /** Оформление заказа из корзины; необязательный промокод `{promoCode}` даёт скидку. */
  router.post('/orders', auth, async (req, res) => {
    const body = new Body(req.body ?? {});
    const address = body.object('deliveryAddress');
    res.status(201).json(
      await deps.placeOrder.execute(currentActor(res), {
        promoCode: body.optionalString('promoCode'),
        deliveryAddress: {
          region: address.string('region'),
          city: address.string('city'),
          street: address.string('street'),
          postalCode: address.optionalString('postalCode') ?? null,
        },
      }),
    );
  });

  router.get('/orders', auth, async (_req, res) => {
    res.json(await deps.listOrders.execute(currentActor(res)));
  });

  router.get('/orders/:id', auth, async (req, res) => {
    res.json(await deps.getOrder.execute(currentActor(res), param(req, 'id')));
  });

  /**
   * Отмена с обязательной причиной `{reason}`: неоплаченный — просто отмена; оплаченный — с возвратом денег;
   * после начала сборки (и тем более после доставки) — нельзя.
   */
  router.post('/orders/:id/cancel', auth, async (req, res) => {
    const body = new Body(req.body);
    res.json(await deps.cancelOrder.execute(currentActor(res), param(req, 'id'), body.string('reason')));
  });

  /** Вернуть деньги за часть позиций, не отменяя заказ (менеджер или администратор региона заказа). */
  router.post('/orders/:id/returns', auth, async (req, res) => {
    const body = new Body(req.body);
    const items = body.objects('items').map((item) => ({ productId: item.string('productId'), quantity: item.integer('quantity') }));
    res.status(201).json(await deps.returnOrderItems.execute(currentActor(res), param(req, 'id'), { items, reason: body.string('reason') }));
  });

  /** Начать сборку заказа (менеджер или администратор). */
  router.post('/orders/:id/assembly', auth, async (req, res) => {
    res.json(await deps.startOrderAssembly.execute(currentActor(res), param(req, 'id')));
  });

  router.post('/orders/:id/deliver', auth, requireRole('admin'), async (req, res) => {
    res.json(await deps.markOrderDelivered.execute(currentActor(res), param(req, 'id')));
  });

  return router;
}
