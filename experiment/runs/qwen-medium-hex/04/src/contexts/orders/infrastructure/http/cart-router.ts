import { Router } from 'express';
import { asyncHandler } from '../../../../shared/infrastructure/http/async-handler';
import { readBody, readPositiveInt, readString } from '../../../../shared/infrastructure/http/body';
import { currentAuth } from '../../../../shared/infrastructure/http/auth';
import { GetCart } from '../../application/use-cases/get-cart';
import { RemoveCartItem } from '../../application/use-cases/remove-cart-item';
import { SetCartItem } from '../../application/use-cases/set-cart-item';

export interface CartRouterDeps {
  getCart: GetCart;
  setCartItem: SetCartItem;
  removeCartItem: RemoveCartItem;
}

export function cartRouter(deps: CartRouterDeps): Router {
  const router = Router();

  router.get(
    '/cart',
    asyncHandler(async (req, res) => {
      res.json(await deps.getCart.execute(currentAuth(req).userId));
    })
  );

  router.put(
    '/cart/items',
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      const cart = await deps.setCartItem.execute({
        userId: currentAuth(req).userId,
        productId: readString(body, 'productId'),
        quantity: readPositiveInt(body, 'quantity'),
      });
      res.json(cart);
    })
  );

  router.delete(
    '/cart/items/:productId',
    asyncHandler(async (req, res) => {
      const cart = await deps.removeCartItem.execute({
        userId: currentAuth(req).userId,
        productId: req.params.productId,
      });
      res.json(cart);
    })
  );

  return router;
}
