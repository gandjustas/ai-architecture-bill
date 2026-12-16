import { Router } from 'express';
import { CartView } from '../../contexts/orders/application/get-cart';
import { HttpDeps } from '../deps';
import { asyncHandler, requireAuth } from '../middleware';

export function cartRouter(deps: HttpDeps): Router {
  const router = Router();
  router.use(requireAuth(deps.authenticate));

  router.get(
    '/cart',
    asyncHandler(async (req, res) => {
      const cart: CartView = await deps.getCart.execute(req.actor!);
      res.status(200).json({ cart });
    }),
  );

  router.post(
    '/cart/items',
    asyncHandler(async (req, res) => {
      await deps.addToCart.execute(req.actor!, {
        productId: req.body?.productId,
        quantity: req.body?.quantity,
      });
      const cart: CartView = await deps.getCart.execute(req.actor!);
      res.status(201).json({ cart });
    }),
  );

  router.delete(
    '/cart/items/:productId',
    asyncHandler(async (req, res) => {
      await deps.removeFromCart.execute(req.actor!, req.params.productId);
      const cart: CartView = await deps.getCart.execute(req.actor!);
      res.status(200).json({ cart });
    }),
  );

  return router;
}
