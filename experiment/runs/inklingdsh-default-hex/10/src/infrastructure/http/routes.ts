import { Router } from 'express';
import { AuthController } from './controllers/authController';
import { CatalogController } from './controllers/catalogController';
import { CartController } from './controllers/cartController';
import { OrderController } from './controllers/orderController';
import { PaymentController } from './controllers/paymentController';
import { authenticate, requireRoles } from './authMiddleware';
import { AuthTokenService } from '../../application/users/ports/authToken';

export interface HttpDeps {
  readonly authController: AuthController;
  readonly catalogController: CatalogController;
  readonly cartController: CartController;
  readonly orderController: OrderController;
  readonly paymentController: PaymentController;
  readonly tokenService: AuthTokenService;
}

export function buildRouter(deps: HttpDeps): Router {
  const router = Router();
  const auth = authenticate(deps.tokenService);
  const admin = requireRoles('admin');
  const managers = requireRoles('manager', 'admin');
  const operators = requireRoles('customer', 'manager', 'admin'); // orders access
  const cancellers = requireRoles('customer', 'manager', 'admin');   // cancel own (customer) / region (manager+admin)
  const helpers = requireRoles('admin', 'support');              // read-only payments

  // Auth
  router.post('/auth/register', deps.authController.register);
  router.post('/auth/login', deps.authController.login);

  // Catalog (public read)
  router.get('/products', deps.catalogController.list);
  router.post('/products', auth, admin, deps.catalogController.create);
  router.post('/products/:id/stock', auth, admin, deps.catalogController.adjustStock);

  // Cart
  router.get('/cart', auth, deps.cartController.get);
  router.post('/cart', auth, deps.cartController.add);
  router.delete('/cart/:productId', auth, deps.cartController.remove);

  // Orders
  router.post('/orders', auth, deps.orderController.checkout);
  router.get('/orders', auth, operators, deps.orderController.list);
  router.get('/orders/:id', auth, operators, deps.orderController.get);
  router.post('/orders/:id/cancel', auth, cancellers, deps.orderController.cancel);
  router.post('/orders/:id/refund', auth, managers, deps.orderController.refund);
  router.post('/orders/:id/assembly', auth, admin, deps.orderController.startAssembly);
  router.post('/orders/:id/deliver', auth, admin, deps.orderController.deliver);

  // Payments
  router.post('/orders/:orderId/pay', auth, deps.paymentController.pay);
  router.get('/payments', auth, helpers, deps.paymentController.list);
  router.get('/payments/:id', auth, helpers, deps.paymentController.get);

  // Admin/manager-only all-orders listing (kept for backwards compatibility)
  router.get('/admin/orders', auth, managers, deps.orderController.listAll);

  return router;
}
