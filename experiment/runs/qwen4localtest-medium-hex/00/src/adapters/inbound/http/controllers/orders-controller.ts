import { Router } from 'express';
import { Container } from '../../../../di/container';
import { asyncHandler } from '../error-handler';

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

  // Card payment through the stub gateway.
  router.post(
    '/:id/pay',
    asyncHandler(async (req, res) => {
      const { cardNumber } = req.body ?? {};
      const order = await container.orders.payOrder.execute(req.actor!, String(req.params.id), cardNumber);
      res.json(order);
    }),
  );

  // Cancel a pending order; stock is returned.
  router.post(
    '/:id/cancel',
    asyncHandler(async (req, res) => {
      const order = await container.orders.cancelOrder.execute(req.actor!, String(req.params.id));
      res.json(order);
    }),
  );

  return router;
}