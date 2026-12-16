import express, { Express } from 'express';
import { CatalogService, CreateProduct, GetProduct, ListProducts, UpdateProduct } from './catalog/application/use-cases';
import { catalogRouter } from './catalog/http/catalog-router';
import { PgProductRepository } from './catalog/infrastructure/pg-product-repository';
import { errorHandler, requireAuth } from './http/middleware';
import {
  CancelOrder,
  CartUseCases,
  Checkout,
  GetOrder,
  ListOrders,
  OrderPaymentService,
} from './orders/application/use-cases';
import { ordersRouter } from './orders/http/orders-router';
import { CatalogAdapter } from './orders/infrastructure/catalog-adapter';
import { PgCartRepository, PgOrderRepository } from './orders/infrastructure/pg-repositories';
import { CapturePayPalPayment, PayOrder } from './payments/application/pay-order';
import { CardPaymentGateway, PayPalPort } from './payments/application/ports';
import { paymentsRouter } from './payments/http/payments-router';
import { OrdersAdapter, PgPaymentRepository, StubCardGateway } from './payments/infrastructure/adapters';
import { FakePayPalClient } from './payments/infrastructure/paypal/fake-paypal-client';
import { PayPalAdapter } from './payments/infrastructure/paypal/paypal-adapter';
import { Database, PgTransactionManager } from './shared/infrastructure/database';
import { SystemClock, UuidGenerator } from './shared/infrastructure/system';
import { Authenticate, EnsureAdmin, GetCurrentUser, LoginUser, RegisterUser } from './users/application/use-cases';
import { HmacTokenService, ScryptPasswordHasher } from './users/infrastructure/crypto';
import { PgUserRepository } from './users/infrastructure/pg-user-repository';
import { usersRouter } from './users/http/users-router';

export interface AppConfig {
  tokenSecret: string;
  cardGateway?: CardPaymentGateway;
  paypal?: PayPalPort;
}

/** Wires adapters to ports and builds the HTTP application. */
export function buildApp(db: Database, config: AppConfig) {
  const tx = new PgTransactionManager(db);
  const ids = new UuidGenerator();
  const clock = new SystemClock();

  // users
  const users = new PgUserRepository(db);
  const hasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService(config.tokenSecret);
  const authenticate = new Authenticate(users, tokens);
  const ensureAdmin = new EnsureAdmin(users, hasher, ids);

  // catalog
  const products = new PgProductRepository(db);
  const catalogApi = new CatalogService(products, tx);

  // orders (talks to catalog only through CatalogApi via an adapter)
  const carts = new PgCartRepository(db);
  const orders = new PgOrderRepository(db);
  const productCatalog = new CatalogAdapter(catalogApi);
  const orderPaymentApi = new OrderPaymentService(orders, clock);

  // payments (talks to orders only through OrderPaymentApi via an adapter)
  const payments = new PgPaymentRepository(db);
  const cardGateway = config.cardGateway ?? new StubCardGateway();
  const paypal = config.paypal ?? new PayPalAdapter(new FakePayPalClient());
  const ordersPort = new OrdersAdapter(orderPaymentApi);
  const payOrder = new PayOrder(payments, ordersPort, cardGateway, paypal, tx, ids, clock);
  const capturePayPal = new CapturePayPalPayment(payments, ordersPort, paypal, tx, clock);

  const auth = requireAuth((token) => authenticate.execute(token));

  const app: Express = express();
  app.use(express.json());
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use(
    usersRouter({
      register: new RegisterUser(users, hasher, ids),
      login: new LoginUser(users, hasher, tokens),
      me: new GetCurrentUser(users),
      auth,
    }),
  );
  app.use(
    catalogRouter({
      list: new ListProducts(products),
      get: new GetProduct(products),
      create: new CreateProduct(products, ids),
      update: new UpdateProduct(products, tx),
      auth,
    }),
  );
  app.use(paymentsRouter({ pay: payOrder, capturePayPal, auth }));
  app.use(
    ordersRouter({
      cart: new CartUseCases(carts, productCatalog, tx),
      checkout: new Checkout(carts, orders, productCatalog, tx, ids, clock),
      cancel: new CancelOrder(orders, productCatalog, tx, clock),
      list: new ListOrders(orders),
      get: new GetOrder(orders),
      auth,
    }),
  );
  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'route not found' } });
  });
  app.use(errorHandler);

  return { app, ensureAdmin };
}
