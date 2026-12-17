import { Router } from 'express';
import { Container } from '../../../../di/container';
import { asyncHandler } from '../error-handler';
import { requireAdmin } from '../middleware/auth';

/** Inbound adapter: HTTP controller for the orders context. */
export function createOrdersRouter(container: Container): Router {
  const router = Router();

  // Checkout from the cart (stock is deducted here).
  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const order = await container.orders.checkout.execute(req.actor!);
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
  router.post(
    '/:id/pay',
    asyncHandler(async (req, res) => {
      const { method, cardNumber, payerEmail } = req.body ?? {};
      const order = await container.orders.payOrder.execute(req.actor!, String(req.params.id), {
        method,
        cardNumber,
        payerEmail,
      });
      res.json(order);
    }),
  );

  // Cancel an order (pending or paid); a paid order is refunded and
  // stock is returned. Delivered orders cannot be cancelled.
  router.post(
    '/:id/cancel',
    asyncHandler(async (req, res) => {
      const order = await container.orders.cancelOrder.execute(req.actor!, String(req.params.id));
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