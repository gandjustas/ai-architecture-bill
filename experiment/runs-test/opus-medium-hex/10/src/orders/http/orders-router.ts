import { RequestHandler, Router } from 'express';
import { actorOf } from '../../http/middleware';
import {
  CancelOrder,
  CartUseCases,
  Checkout,
  DeliverOrder,
  GetOrder,
  ListOrders,
  RefundOrderItems,
  StartOrderAssembly,
} from '../application/use-cases';

export function ordersRouter(deps: {
  cart: CartUseCases;
  checkout: Checkout;
  cancel: CancelOrder;
  refundItems: RefundOrderItems;
  deliver: DeliverOrder;
  startAssembly: StartOrderAssembly;
  list: ListOrders;
  get: GetOrder;
  auth: RequestHandler;
}): Router {
  const r = Router();
  r.use(['/cart', '/orders'], deps.auth);

  r.get('/cart', async (_req, res) => {
    res.json(await deps.cart.view(actorOf(res)));
  });

  r.post('/cart/items', async (req, res) => {
    const body = req.body ?? {};
    res.status(201).json(await deps.cart.addItem(actorOf(res), { productId: body.productId, quantity: body.quantity }));
  });

  r.put('/cart/items/:productId', async (req, res) => {
    res.json(await deps.cart.changeQuantity(actorOf(res), String(req.params.productId), req.body?.quantity));
  });

  r.delete('/cart/items/:productId', async (req, res) => {
    res.json(await deps.cart.removeItem(actorOf(res), String(req.params.productId)));
  });

  /** Checkout; body { deliveryAddress: { region, city, street, postalCode? }, promoCode? }. */
  r.post('/orders', async (req, res) => {
    const body = req.body ?? {};
    res.status(201).json(await deps.checkout.execute(actorOf(res), { promoCode: body.promoCode, deliveryAddress: body.deliveryAddress }));
  });

  r.get('/orders', async (_req, res) => {
    res.json(await deps.list.execute(actorOf(res)));
  });

  r.get('/orders/:id', async (req, res) => {
    res.json(await deps.get.execute(actorOf(res), String(req.params.id)));
  });

  r.post('/orders/:id/cancel', async (req, res) => {
    res.json(await deps.cancel.execute(actorOf(res), String(req.params.id), req.body?.reason));
  });

  /** Partial refund without cancelling: body { items: [{ productId, quantity }], reason } (manager/admin of the region). */
  r.post('/orders/:id/refunds', async (req, res) => {
    const body = req.body ?? {};
    res.status(201).json(await deps.refundItems.execute(actorOf(res), String(req.params.id), { items: body.items, reason: body.reason }));
  });

  r.post('/orders/:id/start-assembly', async (req, res) => {
    res.json(await deps.startAssembly.execute(actorOf(res), String(req.params.id)));
  });

  r.post('/orders/:id/deliver', async (req, res) => {
    res.json(await deps.deliver.execute(actorOf(res), String(req.params.id)));
  });

  return r;
}
