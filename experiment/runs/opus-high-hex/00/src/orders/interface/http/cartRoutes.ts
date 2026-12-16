import { Router } from 'express';
import { asyncHandler } from '../../../platform/http/asyncHandler';
import { principalOf, requireAuth } from '../../../platform/http/auth';
import { bodyOf, requireInteger, requireUuid, uuidParam } from '../../../platform/http/validation';
import type {
  AddCartItem,
  ChangeCartItemQuantity,
  ClearCart,
  GetCart,
  RemoveCartItem,
} from '../../application/cartUseCases';

export function createCartRouter(useCases: {
  getCart: GetCart;
  addCartItem: AddCartItem;
  changeCartItemQuantity: ChangeCartItemQuantity;
  removeCartItem: RemoveCartItem;
  clearCart: ClearCart;
}): Router {
  const router = Router();
  router.use(requireAuth);

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      res.json(await useCases.getCart.execute(principalOf(res)));
    }),
  );

  router.post(
    '/items',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      res.json(
        await useCases.addCartItem.execute(principalOf(res), {
          productId: requireUuid(body, 'productId'),
          quantity: requireInteger(body, 'quantity'),
        }),
      );
    }),
  );

  router.put(
    '/items/:productId',
    asyncHandler(async (req, res) => {
      const productId = uuidParam(req, 'productId');
      const body = bodyOf(req);
      res.json(
        await useCases.changeCartItemQuantity.execute(principalOf(res), {
          productId,
          quantity: requireInteger(body, 'quantity'),
        }),
      );
    }),
  );

  router.delete(
    '/items/:productId',
    asyncHandler(async (req, res) => {
      res.json(await useCases.removeCartItem.execute(principalOf(res), uuidParam(req, 'productId')));
    }),
  );

  router.delete(
    '/',
    asyncHandler(async (_req, res) => {
      res.json(await useCases.clearCart.execute(principalOf(res)));
    }),
  );

  return router;
}
