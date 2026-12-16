import { RequestHandler, Router } from 'express';
import { asyncHandler } from '../../../../shared/presentation/http/async-handler';
import { CartController } from './cart-controller';
import { OrdersController } from './orders-controller';

/**
 * The cart is part of the orders context: it is the entry point of ordering.
 */
export function buildOrdersRoutes(deps: {
  controller: OrdersController;
  cartController: CartController;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();
  router.use(deps.requireAuth);

  // Cart
  router.get('/cart', asyncHandler(deps.cartController.get));
  router.post('/cart/items', asyncHandler(deps.cartController.addItem));
  router.patch('/cart/items/:productId', asyncHandler(deps.cartController.updateItem));
  router.delete('/cart/items/:productId', asyncHandler(deps.cartController.removeItem));

  // Orders
  router.post('/orders', asyncHandler(deps.controller.place));
  router.get('/orders', asyncHandler(deps.controller.list));
  router.get('/orders/:id', asyncHandler(deps.controller.get));
  router.post('/orders/:id/cancel', asyncHandler(deps.controller.cancel));
  router.post('/orders/:id/packing', asyncHandler(deps.controller.startPacking));
  router.post('/orders/:id/refund', asyncHandler(deps.controller.refundItems));
  router.post('/orders/:id/deliver', asyncHandler(deps.controller.deliver));

  return router;
}
