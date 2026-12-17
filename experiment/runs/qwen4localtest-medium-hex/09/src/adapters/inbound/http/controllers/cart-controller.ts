import { Router } from 'express';
import { Container } from '../../../../di/container';
import { asyncHandler } from '../error-handler';

/** Inbound adapter: HTTP controller for the buyer cart (orders context). */
export function createCartRouter(container: Container): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.json(await container.orders.getCart.execute(req.actor!));
    }),
  );

  router.post(
    '/items',
    asyncHandler(async (req, res) => {
      const { productId, quantity } = req.body ?? {};
      await container.orders.addToCart.execute(req.actor!, { productId, quantity });
      res.status(201).json(await container.orders.getCart.execute(req.actor!));
    }),
  );

  router.delete(
    '/items/:productId',
    asyncHandler(async (req, res) => {
      await container.orders.removeFromCart.execute(req.actor!, String(req.params.productId));
      res.status(204).end();
    }),
  );

  router.delete(
    '/',
    asyncHandler(async (req, res) => {
      await container.orders.clearCart.execute(req.actor!);
      res.status(204).end();
    }),
  );

  return router;
}