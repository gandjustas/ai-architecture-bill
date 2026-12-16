import { RequestHandler, Router } from 'express';
import { bodyOf, principalOf } from '../../../infrastructure/http/http-support';
import { validationError } from '../../../shared/kernel/errors';
import { PaymentMethod } from '../../application/ports';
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
  MarkOrderDelivered,
  PayOrder,
  RefundOrderItems,
  StartOrderAssembly,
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
  refundItems: RefundOrderItems;
  startAssembly: StartOrderAssembly;
  markDelivered: MarkOrderDelivered;
  listOrders: ListOrders;
  getOrder: GetOrder;
}

const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/**
 * Body of POST /orders/:id/pay:
 *   { "method": "card", "card": {...} }  (`method` may be omitted for cards)
 *   an optional "amountKopecks" pays only that part of the order; an order can be paid in parts
 *   { "method": "paypal", "paypal": { "email": "..." } }
 */
function parsePaymentMethod(body: Record<string, unknown>): PaymentMethod {
  const method = body.method ?? 'card';
  if (method === 'card') {
    const card = asObject(body.card);
    return {
      type: 'card',
      card: { number: card.number, expMonth: card.expMonth, expYear: card.expYear, cvc: card.cvc },
    };
  }
  if (method === 'paypal') {
    return { type: 'paypal', email: asObject(body.paypal).email };
  }
  throw validationError('unsupported_payment_method', 'method must be "card" or "paypal"');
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
  router.post('/orders', async (req, res) => {
    // body: { "deliveryAddress": { region, city, street }, "promoCode": "SALE20" (optional) }
    const body = bodyOf(req);
    res
      .status(201)
      .json(
        await useCases.checkout.execute(principalOf(res), {
          deliveryAddress: body.deliveryAddress,
          promoCode: body.promoCode,
        }),
      );
  });

  router.get('/orders', async (_req, res) => {
    res.json(await useCases.listOrders.execute(principalOf(res)));
  });

  router.get('/orders/:id', async (req, res) => {
    res.json(await useCases.getOrder.execute(principalOf(res), String(req.params.id)));
  });

  router.post('/orders/:id/pay', async (req, res) => {
    const result = await useCases.payOrder.execute(principalOf(res), {
      orderId: String(req.params.id),
      method: parsePaymentMethod(bodyOf(req)),
      // optional: pay only a part of the order now (default: all that is left)
      amountKopecks: bodyOf(req).amountKopecks,
    });
    if (result.status === 'declined') {
      res.status(402).json({
        error: { code: 'payment_declined', message: 'The payment was declined', reason: result.declineReason },
        paymentMethod: result.paymentMethod,
        order: result.order,
      });
      return;
    }
    res.json({
      ...result.order,
      paymentId: result.paymentId,
      paymentMethod: result.paymentMethod,
      paymentAmountKopecks: result.amountKopecks,
    });
  });

  router.post('/orders/:id/cancel', async (req, res) => {
    const result = await useCases.cancelOrder.execute(
      principalOf(res),
      String(req.params.id),
      bodyOf(req).reason,
    );
    if (result.status === 'refund_failed') {
      res.status(502).json({
        error: {
          code: 'refund_failed',
          message: 'The payment provider refused the refund; the order was not cancelled',
          reason: result.failureReason,
        },
        order: result.order,
      });
      return;
    }
    res.json(result.order);
  });

  // managers and administrators of the order's region return money for some items, without cancelling
  router.post('/orders/:id/refund', async (req, res) => {
    const body = bodyOf(req);
    const result = await useCases.refundItems.execute(principalOf(res), String(req.params.id), {
      items: body.items,
      reason: body.reason,
    });
    if (result.status === 'refund_failed') {
      res.status(502).json({
        error: {
          code: 'refund_failed',
          message: 'The payment provider refused the refund; nothing was returned to stock',
          reason: result.failureReason,
        },
        order: result.order,
      });
      return;
    }
    res.json({ ...result.order, refund: result.refund });
  });

  // administrators record that assembly started; the order can no longer be cancelled afterwards
  router.post('/orders/:id/start-assembly', async (req, res) => {
    res.json(await useCases.startAssembly.execute(principalOf(res), String(req.params.id)));
  });

  // administrators confirm delivery; a delivered order can no longer be cancelled
  router.post('/orders/:id/deliver', async (req, res) => {
    res.json(await useCases.markDelivered.execute(principalOf(res), String(req.params.id)));
  });

  return router;
}
