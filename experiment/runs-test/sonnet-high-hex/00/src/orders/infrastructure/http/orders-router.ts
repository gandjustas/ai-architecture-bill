import { RequestHandler, Router } from 'express';
import { bodyOf, principalOf } from '../../../infrastructure/http/http-support';
import {
  AddToCart,
  ClearCart,
  GetCart,
  RemoveFromCart,
  SetCartItemQuantity,
} from '../../application/cart-use-cases';
import {
  CancelOrder,
  Checkout,
  GetOrder,
  ListOrders,
  PayOrder,
} from '../../application/order-use-cases';

export interface OrdersUseCases {
  getCart: GetCart;
  addToCart: AddToCart;
  setCartItemQuantity: SetCartItemQuantity;
  removeFromCart: RemoveFromCart;
  clearCart: ClearCart;
  checkout: Checkout;
  payOrder: PayOrder;
  cancelOrder: CancelOrder;
  listOrders: ListOrders;
  getOrder: GetOrder;
}

/** Driving adapter: HTTP controllers for the orders context (cart + orders). */
export function createOrdersRouter(useCases: OrdersUseCases, authenticated: RequestHandler): Router {
  const router = Router();
  router.use(['/cart', '/orders'], authenticated);

  // ---- cart ----
  router.get('/cart', async (_req, res) => {
    res.json(await useCases.getCart.execute(principalOf(res)));
  });

  router.post('/cart/items', async (req, res) => {
    const body = bodyOf(req);
    const productId = typeof body.productId === 'string' ? body.productId : '';
    res
      .status(201)
      .json(await useCases.addToCart.execute(principalOf(res), { productId, quantity: body.quantity }));
  });

  router.put('/cart/items/:productId', async (req, res) => {
    const body = bodyOf(req);
    res.json(
      await useCases.setCartItemQuantity.execute(principalOf(res), {
        productId: String(req.params.productId),
        quantity: body.quantity,
      }),
    );
  });

  router.delete('/cart/items/:productId', async (req, res) => {
    res.json(await useCases.removeFromCart.execute(principalOf(res), String(req.params.productId)));
  });

  router.delete('/cart', async (_req, res) => {
    await useCases.clearCart.execute(principalOf(res));
    res.status(204).end();
  });

  // ---- orders ----
  router.post('/orders', async (_req, res) => {
    res.status(201).json(await useCases.checkout.execute(principalOf(res)));
  });

  router.get('/orders', async (_req, res) => {
    res.json(await useCases.listOrders.execute(principalOf(res)));
  });

  router.get('/orders/:id', async (req, res) => {
    res.json(await useCases.getOrder.execute(principalOf(res), String(req.params.id)));
  });

  router.post('/orders/:id/pay', async (req, res) => {
    const body = bodyOf(req);
    const card = typeof body.card === 'object' && body.card !== null ? (body.card as Record<string, unknown>) : {};
    const result = await useCases.payOrder.execute(principalOf(res), {
      orderId: String(req.params.id),
      card: { number: card.number, expMonth: card.expMonth, expYear: card.expYear, cvc: card.cvc },
    });
    if (result.status === 'declined') {
      res.status(402).json({
        error: { code: 'payment_declined', message: 'The payment was declined', reason: result.declineReason },
        order: result.order,
      });
      return;
    }
    res.json({ ...result.order, paymentId: result.paymentId });
  });

  router.post('/orders/:id/cancel', async (req, res) => {
    res.json(await useCases.cancelOrder.execute(principalOf(res), String(req.params.id)));
  });

  return router;
}
