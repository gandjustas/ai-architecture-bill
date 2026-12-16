import { RequestHandler, Router } from 'express';
import { ValidationError } from '../../../shared/domain/errors';
import { actorOf, asyncHandler, int, str } from '../../../shared/infrastructure/http/http';
import { AddToCart, GetCart, RemoveFromCart } from '../../application/use-cases/cartUseCases';
import { CancelOrder, Checkout, GetOrder, ListOrders, MarkOrderDelivered, ReturnOrderItems, StartOrderAssembly } from '../../application/use-cases/orderUseCases';

export interface OrdersUseCases {
  getCart: GetCart; addToCart: AddToCart; removeFromCart: RemoveFromCart;
  checkout: Checkout; cancel: CancelOrder; deliver: MarkOrderDelivered; startAssembly: StartOrderAssembly; returnItems: ReturnOrderItems; list: ListOrders; get: GetOrder;
}

export function createOrdersRouter(uc: OrdersUseCases, auth: RequestHandler): Router {
  const r = Router();
  r.use(auth);

  // --- корзина ---
  r.get('/cart', asyncHandler(async (req, res) => { res.json(await uc.getCart.execute(actorOf(req))); }));
  r.post('/cart/items', asyncHandler(async (req, res) => {
    const b = req.body ?? {};
    res.json(await uc.addToCart.execute(actorOf(req), str(b.productId, 'productId'), int(b.quantity, 'quantity')));
  }));
  r.delete('/cart/items/:productId', asyncHandler(async (req, res) => {
    const q = req.query.quantity;
    res.json(await uc.removeFromCart.execute(
      actorOf(req), req.params.productId, typeof q === 'string' ? Number(q) : undefined));
  }));

  // --- заказы ---
  r.post('/orders', asyncHandler(async (req, res) => { {
    const a = req.body?.deliveryAddress ?? {};
    const deliveryAddress = {
      region: str(a.region, 'deliveryAddress.region'), city: str(a.city, 'deliveryAddress.city'),
      street: str(a.street, 'deliveryAddress.street'), house: str(a.house, 'deliveryAddress.house'),
    };
    res.status(201).json(await uc.checkout.execute(
      actorOf(req), deliveryAddress, str(req.body?.promoCode, 'promoCode', { optional: true }) || undefined));
  } }));
  r.get('/orders', asyncHandler(async (req, res) => { res.json(await uc.list.execute(actorOf(req))); }));
  r.get('/orders/:id', asyncHandler(async (req, res) => { res.json(await uc.get.execute(actorOf(req), req.params.id)); }));
  r.post('/orders/:id/cancel', asyncHandler(async (req, res) => { res.json(await uc.cancel.execute(actorOf(req), req.params.id, str(req.body?.reason, 'reason'))); }));

  // менеджер/администратор региона: возврат денег за часть позиций без отмены заказа
  // { items: [{ productId, quantity }], reason }
  r.post('/orders/:id/return-items', asyncHandler(async (req, res) => {
    const raw = req.body?.items;
    if (!Array.isArray(raw)) throw new ValidationError('items: ожидается массив');
    const items = raw.map((i: any, n: number) => ({
      productId: str(i?.productId, `items[${n}].productId`), quantity: int(i?.quantity, `items[${n}].quantity`),
    }));
    res.json(await uc.returnItems.execute(actorOf(req), req.params.id, items, str(req.body?.reason, 'reason')));
  }));

  // менеджер/администратор: начало сборки (проверка в use case)
  r.post('/orders/:id/start-assembly', asyncHandler(async (req, res) => { res.json(await uc.startAssembly.execute(actorOf(req), req.params.id)); }));

  // только администратор (проверка в use case)
  r.post('/orders/:id/deliver', asyncHandler(async (req, res) => { res.json(await uc.deliver.execute(actorOf(req), req.params.id)); }));

  return r;
}
