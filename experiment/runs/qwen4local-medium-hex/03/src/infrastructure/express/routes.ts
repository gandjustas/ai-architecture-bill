import { Router } from 'express';
import { createAuthMiddleware, requireAuth, requireRole } from './middleware/auth';
import { ah } from './middleware/error-handler';
import { TokenService } from '../../contexts/users/application/ports';
import { createAuthController } from './controllers/auth-controller';
import { createCatalogController } from './controllers/catalog-controller';
import { createCartController } from './controllers/cart-controller';
import { createOrdersController } from './controllers/orders-controller';

export interface RouterDeps {
  tokens: TokenService;
  authController: ReturnType<typeof createAuthController>;
  catalogController: ReturnType<typeof createCatalogController>;
  cartController: ReturnType<typeof createCartController>;
  ordersController: ReturnType<typeof createOrdersController>;
}

/**
 * HTTP-маршруты. Контроллеры вызывают только use cases;
 * доступ к БД инкапсулирован в репозиториях инфраструктурного слоя.
 */
export function createRouter(deps: RouterDeps): Router {
  const router = Router();
  router.use(createAuthMiddleware(deps.tokens));

  // --- users: регистрация и вход ---
  router.post('/auth/register', ah(deps.authController.register));
  router.post('/auth/login', ah(deps.authController.login));
  router.get('/auth/me', requireAuth, ah(deps.authController.me));

  // --- catalog ---
  router.get('/products', ah(deps.catalogController.list));
  router.get('/products/:id', ah(deps.catalogController.get));
  router.post('/products', requireAuth, requireRole('admin'), ah(deps.catalogController.create));
  router.patch(
    '/products/:id/stock',
    requireAuth,
    requireRole('admin'),
    ah(deps.catalogController.adjustStock)
  );

  // --- корзина покупателя ---
  router.get('/cart', requireAuth, ah(deps.cartController.get));
  router.post('/cart', requireAuth, ah(deps.cartController.add));
  router.delete('/cart/:productId', requireAuth, ah(deps.cartController.remove));

  // --- заказы ---
  router.post('/orders/checkout', requireAuth, ah(deps.ordersController.checkout));
  router.post('/orders/:id/pay', requireAuth, ah(deps.ordersController.pay));
  router.post('/orders/:id/cancel', requireAuth, ah(deps.ordersController.cancel));
  router.post(
    '/orders/:id/deliver',
    requireAuth,
    requireRole('admin'),
    ah(deps.ordersController.deliver)
  );
  router.get('/orders', requireAuth, ah(deps.ordersController.listMine));
  router.get('/orders/all', requireAuth, requireRole('admin'), ah(deps.ordersController.listAll));

  return router;
}
