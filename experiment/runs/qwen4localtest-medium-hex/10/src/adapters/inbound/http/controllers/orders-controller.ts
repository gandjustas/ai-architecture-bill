import { Router } from 'express';
import { Container } from '../../../../di/container';
import { asyncHandler } from '../error-handler';
import { requireAdmin } from '../middleware/auth';

/** Inbound adapter: HTTP controller for the orders context. */
export function createOrdersRouter(container: Container): Router {
  const router = Router();

  // Checkout from the cart (stock is deducted here; an optional promo
  // code may be provided and is validated by the use case; the delivery
  // region is taken from the buyer's delivery address).
  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const { promoCode, deliveryRegion } = req.body ?? {};
      const order = await container.orders.checkout.execute(req.actor!, { promoCode, deliveryRegion });
      res.status(201).json(order);
    }),
  );

  // Buyers see their own orders; administrators see all orders.
  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.json(await container.orders.listOrders.execute(req.actor!));
    }),
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      res.json(await container.orders.getOrder.execute(req.actor!, String(req.params.id)));
    }),
  );

  // Payment through the selected gateway: card or PayPal (stub APIs).
  // The order can be paid in parts: amountCents specifies the part, or
  // the whole remaining amount is paid when it is omitted.
  router.post(
    '/:id/pay',
    asyncHandler(async (req, res) => {
      const { method, cardNumber, payerEmail, amountCents } = req.body ?? {};
      const order = await container.orders.payOrder.execute(req.actor!, String(req.params.id), {
        method,
        cardNumber,
        payerEmail,
        amountCents,
      });
      res.json(order);
    }),
  );

  // Cancel an order (pending or paid, and only while assembly has not
  // started). The canceller provides the reason: it is stored in the
  // refund (if any) and included in the buyer notification. Stock is
  // returned in every successful case.
  router.post(
    '/:id/cancel',
    asyncHandler(async (req, res) => {
      const { reason } = req.body ?? {};
      const order = await container.orders.cancelOrder.execute(req.actor!, String(req.params.id), reason);
      res.json(order);
    }),
  );

  // Refund money for selected order positions WITHOUT cancelling the
  // order (manager or administrator, only orders of their region).
  // The amount is computed from the returned items taking the order
  // discount into account; returned items go back to stock.
  router.post(
    '/:id/refund',
    asyncHandler(async (req, res) => {
      const { items, reason } = req.body ?? {};
      const result = await container.orders.refundItems.execute(req.actor!, {
        orderId: String(req.params.id),
        items,
        reason,
      });
      res.json(result);
    }),
  );

  // Start the assembly stage (administrator only). After assembly has
  // started the order can no longer be cancelled.
  router.post(
    '/:id/assemble',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const order = await container.orders.startAssembly.execute(req.actor!, String(req.params.id));
      res.json(order);
    }),
  );

  // Mark a paid order as delivered (administrator only).
  router.post(
    '/:id/deliver',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const order = await container.orders.markOrderDelivered.execute(req.actor!, String(req.params.id));
      res.json(order);
    }),
  );

  return router;
}