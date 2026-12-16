import express, { type Express } from 'express';
import * as catalog from '../catalog';
import * as orders from '../orders';
import * as payments from '../payments';
import { Database } from '../shared/infrastructure/Database';
import { runMigrations } from '../shared/infrastructure/migrations';
import { PgTransactionManager } from '../shared/infrastructure/PgTransactionManager';
import { SystemClock, UuidGenerator } from '../shared/infrastructure/system';
import { authMiddleware } from '../shared/http/auth';
import { errorHandler, notFoundHandler } from '../shared/http/errorHandler';
import * as users from '../users';
import { CatalogGatewayAdapter } from './adapters/CatalogGatewayAdapter';
import { OrdersPortAdapter } from './adapters/OrdersPortAdapter';
import type { AppConfig } from './config';

export const PAYPAL_SANDBOX_PATH = '/paypal-sandbox';

export const allMigrations = [
  ...users.usersMigrations,
  ...catalog.catalogMigrations,
  ...orders.ordersMigrations,
  ...payments.paymentsMigrations,
];

export interface Container {
  app: Express;
  db: Database;
  /** Применяет миграции и создаёт администратора из конфигурации. */
  init(): Promise<void>;
  close(): Promise<void>;
}

/** Composition root: единственное место, где контексты связываются друг с другом. */
export function buildContainer(config: Pick<AppConfig, 'databaseUrl' | 'tokenSecret' | 'admin'> & { publicUrl?: string }): Container {
  const db = new Database(config.databaseUrl);
  const publicUrl = (config.publicUrl ?? 'http://localhost:4206').replace(/\/$/, '');
  const tx = new PgTransactionManager(db);
  const ids = new UuidGenerator();
  const clock = new SystemClock();

  // users
  const userRepo = new users.PgUserRepository(db);
  const hasher = new users.ScryptPasswordHasher();
  const tokens = new users.HmacTokenService(config.tokenSecret);
  const registerUser = new users.RegisterUser(userRepo, hasher, ids, clock);
  const loginUser = new users.LoginUser(userRepo, hasher, tokens);
  const authenticateUser = new users.AuthenticateUser(userRepo, tokens);
  const getUser = new users.GetUser(userRepo);
  const ensureAdmin = new users.EnsureAdmin(userRepo, registerUser);

  // catalog
  const productRepo = new catalog.PgProductRepository(db);
  const catalogApi: catalog.CatalogApi = new catalog.CatalogService(productRepo, tx, clock);

  // orders
  const catalogGateway = new CatalogGatewayAdapter(catalogApi);
  const cartRepo = new orders.PgCartRepository(db);
  const orderRepo = new orders.PgOrderRepository(db);
  const ordersApi: orders.OrdersApi = new orders.OrdersService(orderRepo, clock);

  // payments
  const paymentRepo = new payments.PgPaymentRepository(db);
  const ordersPort = new OrdersPortAdapter(ordersApi);
  const cardGateway = new payments.StubPaymentGateway();
  const paypalApi = new payments.StubPaypalApi(`${publicUrl}${PAYPAL_SANDBOX_PATH}`);
  const paypalGateway = new payments.PaypalGatewayAdapter(paypalApi);
  const payOrder = new payments.PayOrder(
    new payments.PayByCard(paymentRepo, ordersPort, cardGateway, tx, ids, clock),
    new payments.StartPaypalPayment(paymentRepo, ordersPort, paypalGateway, tx, ids, clock),
  );
  const completeWalletPayment = new payments.CompleteWalletPayment(paymentRepo, ordersPort, paypalGateway, tx, clock);
  const getPayment = new payments.GetPayment(paymentRepo);

  const requireAuth = authMiddleware((token) => authenticateUser.execute(token));

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use(users.usersRouter({ registerUser, loginUser, getUser, requireAuth }));
  app.use(
    catalog.catalogRouter({
      createProduct: new catalog.CreateProduct(productRepo, ids, clock),
      updateProduct: new catalog.UpdateProduct(productRepo, clock),
      listProducts: new catalog.ListProducts(productRepo),
      getProduct: new catalog.GetProduct(productRepo),
      requireAuth,
    }),
  );
  app.use(
    orders.ordersRouter({
      getCart: new orders.GetCart(cartRepo, catalogGateway),
      addToCart: new orders.AddToCart(cartRepo, catalogGateway),
      updateCartItem: new orders.UpdateCartItem(cartRepo, catalogGateway),
      removeFromCart: new orders.RemoveFromCart(cartRepo, catalogGateway),
      clearCart: new orders.ClearCart(cartRepo, catalogGateway),
      placeOrder: new orders.PlaceOrder(cartRepo, orderRepo, catalogGateway, tx, ids, clock),
      cancelOrder: new orders.CancelOrder(orderRepo, catalogGateway, tx, clock),
      listOrders: new orders.ListOrders(orderRepo),
      getOrder: new orders.GetOrder(orderRepo),
      requireAuth,
    }),
  );
  app.use(payments.paymentsRouter({ payOrder, completeWalletPayment, getPayment, requireAuth }));
  // Имитация сайта PayPal для заглушки (страница подтверждения оплаты покупателем).
  app.use(PAYPAL_SANDBOX_PATH, payments.paypalSandboxRouter(paypalApi));
  app.use(notFoundHandler);
  app.use(errorHandler);

  return {
    app,
    db,
    async init() {
      await runMigrations(db, allMigrations);
      if (config.admin) await ensureAdmin.execute(config.admin);
    },
    close: () => db.close(),
  };
}
