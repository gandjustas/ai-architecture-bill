import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { requireAuth, requireAdmin, errorHandler } from './middleware.js';
import { createAuthController, type AuthControllerDeps } from './authController.js';
import { createProductsController, type ProductsControllerDeps } from './productsController.js';
import { createCartController, type CartControllerDeps } from './cartController.js';
import { createOrdersController, type OrdersControllerDeps } from './ordersController.js';
import { createPaymentsController, type PaymentsControllerDeps } from './paymentsController.js';
import type { TokenService } from '../../contexts/users/ports/tokenService.js';

export interface AppDeps extends AuthControllerDeps, ProductsControllerDeps, CartControllerDeps, OrdersControllerDeps, PaymentsControllerDeps {
  tokens: TokenService;
}

/** Express app factory. Controllers are thin: they translate HTTP <-> use cases.
 *  No database or driver access happens here. */
export function buildApp(deps: AppDeps): Express {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  const auth = createAuthController({ registerUser: deps.registerUser, loginUser: deps.loginUser });
  const products = createProductsController({
    listProducts: deps.listProducts,
    createProduct: deps.createProduct,
    updateProduct: deps.updateProduct,
  });
  const cart = createCartController({
    getCart: deps.getCart,
    addCartItem: deps.addCartItem,
    removeCartItem: deps.removeCartItem,
  });
  const orders = createOrdersController({
    placeOrder: deps.placeOrder,
    listOrders: deps.listOrders,
    getOrder: deps.getOrder,
    cancelOrder: deps.cancelOrder,
    refundOrderItems: deps.refundOrderItems,
    deliverOrder: deps.deliverOrder,
    startAssembly: deps.startAssembly,
  });
  const payments = createPaymentsController({
    payOrder: deps.payOrder,
    getOrderPayments: deps.getOrderPayments,
  });

  const authMiddleware = requireAuth(deps.tokens);

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/api/auth/register', (req, res, next) => {
    auth.register(req, res).catch(next);
  });
  app.post('/api/auth/login', (req, res, next) => {
    auth.login(req, res).catch(next);
  });

  app.get('/api/auth/me', authMiddleware, (req, res) => auth.me(req, res));

  app.get('/api/products', authMiddleware, (req, res, next) => {
    products.list(req, res).catch(next);
  });
  app.post('/api/products', authMiddleware, requireAdmin, (req, res, next) => {
    products.create(req, res).catch(next);
  });
  app.patch('/api/products/:id', authMiddleware, requireAdmin, (req, res, next) => {
    products.update(req, res).catch(next);
  });

  app.get('/api/cart', authMiddleware, (req, res, next) => {
    cart.get(req, res).catch(next);
  });
  app.post('/api/cart/items', authMiddleware, (req, res, next) => {
    cart.add(req, res).catch(next);
  });
  app.delete('/api/cart/items/:productId', authMiddleware, (req, res, next) => {
    cart.remove(req, res).catch(next);
  });

  app.post('/api/orders', authMiddleware, (req, res, next) => {
    orders.place(req, res).catch(next);
  });
  app.get('/api/orders', authMiddleware, (req, res, next) => {
    orders.list(req, res).catch(next);
  });
  app.get('/api/orders/:id', authMiddleware, (req, res, next) => {
    orders.get(req, res).catch(next);
  });
  app.post('/api/orders/:id/cancel', authMiddleware, (req, res, next) => {
    orders.cancel(req, res).catch(next);
  });
  app.post('/api/orders/:id/refund', authMiddleware, (req, res, next) => {
    orders.refund(req, res).catch(next);
  });
  app.post('/api/orders/:id/deliver', authMiddleware, requireAdmin, (req, res, next) => {
    orders.deliver(req, res).catch(next);
  });
  app.post('/api/orders/:id/assembly/start', authMiddleware, requireAdmin, (req, res, next) => {
    orders.assemblyStart(req, res).catch(next);
  });
  app.post('/api/orders/:id/pay', authMiddleware, (req, res, next) => {
    payments.pay(req, res).catch(next);
  });
  app.get('/api/orders/:id/payments', authMiddleware, (req, res, next) => {
    payments.listForOrder(req, res).catch(next);
  });

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: { code: 'not_found', message: 'route not found' } });
  });
  app.use(errorHandler);

  return app;
}
