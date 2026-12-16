import { RequestHandler, Router } from 'express';
import { AddToCart, GetCart, RemoveCartItem, UpdateCartItem } from '../application/usecases';

export function cartController(
  deps: {
    addToCart: AddToCart;
    updateCartItem: UpdateCartItem;
    removeCartItem: RemoveCartItem;
    getCart: GetCart;
  },
  auth: RequestHandler,
): Router {
  const router = Router();
  router.use(auth);

  router.get('/', async (req, res) => {
    const actor = req.actor!;
    res.json(await deps.getCart.execute(actor.userId));
  });

  router.post('/items', async (req, res) => {
    const actor = req.actor!;
    await deps.addToCart.execute(actor.userId, req.body ?? {});
    res.status(200).json(await deps.getCart.execute(actor.userId));
  });

  router.patch('/items/:productId', async (req, res) => {
    const actor = req.actor!;
    await deps.updateCartItem.execute(actor.userId, req.params.productId, req.body ?? {});
    res.json(await deps.getCart.execute(actor.userId));
  });

  router.delete('/items/:productId', async (req, res) => {
    const actor = req.actor!;
    await deps.removeCartItem.execute(actor.userId, req.params.productId);
    res.status(204).end();
  });

  return router;
}
