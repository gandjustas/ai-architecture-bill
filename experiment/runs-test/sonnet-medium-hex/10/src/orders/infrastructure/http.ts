import { RequestHandler, Router } from 'express';
import { AddToCart, CancelOrder, Checkout, GetCart, GetOrder, ListOrders, MarkOrderDelivered, RefundOrderItems, StartOrderAssembly, RemoveFromCart } from '../application/useCases';
import { actorOf, wrap } from '../../shared/infrastructure/http';

export function ordersRouter(
  auth: RequestHandler,
  uc: {
    addToCart: AddToCart; removeFromCart: RemoveFromCart; getCart: GetCart;
    checkout: Checkout; cancel: CancelOrder; deliver: MarkOrderDelivered; startAssembly: StartOrderAssembly; refundItems: RefundOrderItems; list: ListOrders; get: GetOrder;
  }
): Router {
  const r = Router();
  r.use(['/cart', '/orders'], auth);
  r.get('/cart', wrap(async (_req, res) => { res.json(await uc.getCart.execute(actorOf(res))); }));
  r.post('/cart/items', wrap(async (req, res) => {
    res.status(201).json(await uc.addToCart.execute(actorOf(res), { productId: req.body?.productId, quantity: req.body?.quantity }));
  }));
  r.delete('/cart/items/:productId', wrap(async (req, res) => {
    res.json(await uc.removeFromCart.execute(actorOf(res), String(req.params.productId)));
  }));
  r.post('/orders', wrap(async (req, res) => { res.status(201).json(await uc.checkout.execute(actorOf(res), { promoCode: req.body?.promoCode, address: req.body?.address })); }));
  r.get('/orders', wrap(async (_req, res) => { res.json(await uc.list.execute(actorOf(res))); }));
  r.get('/orders/:id', wrap(async (req, res) => { res.json(await uc.get.execute(actorOf(res), String(req.params.id))); }));
  r.post('/orders/:id/cancel', wrap(async (req, res) => { res.json(await uc.cancel.execute(actorOf(res), String(req.params.id), req.body?.reason)); }));
  r.post('/orders/:id/start-assembly', wrap(async (req, res) => { res.json(await uc.startAssembly.execute(actorOf(res), String(req.params.id))); }));
  r.post('/orders/:id/refund', wrap(async (req, res) => {
    res.json(await uc.refundItems.execute(actorOf(res), String(req.params.id), { items: req.body?.items, reason: req.body?.reason }));
  }));
  r.post('/orders/:id/deliver', wrap(async (req, res) => { res.json(await uc.deliver.execute(actorOf(res), String(req.params.id))); }));
  return r;
}
