import { randomUUID } from 'node:crypto';
import express, { Express } from 'express';
import { Pool } from 'pg';
import { CatalogService } from './catalog/application/stock-service';
import {
  CreateProduct,
  GetProduct,
  ListProducts,
  UpdateProduct,
} from './catalog/application/use-cases';
import { createCatalogRouter } from './catalog/infrastructure/http/catalog-router';
import { PgProductRepository } from './catalog/infrastructure/pg-product-repository';
import { migrate } from './infrastructure/db/migrate';
import { PgDatabase } from './infrastructure/db/pg-database';
import { createAuthMiddleware } from './infrastructure/http/auth-middleware';
import { errorHandler, notFoundHandler } from './infrastructure/http/http-support';
import {
  AddToCart,
  ClearCart,
  GetCart,
  RemoveFromCart,
  SetCartItemQuantity,
} from './orders/application/cart-use-cases';
import {
  CancelOrder,
  Checkout,
  GetOrder,
  ListOrders,
  MarkOrderDelivered,
  RefundOrderItems,
  StartOrderAssembly,
  PayOrder,
} from './orders/application/order-use-cases';
import { CatalogGatewayAdapter } from './orders/infrastructure/catalog-gateway-adapter';
import { createOrdersRouter } from './orders/infrastructure/http/orders-router';
import { PaymentGatewayAdapter } from './orders/infrastructure/payment-gateway-adapter';
import { PgCartRepository } from './orders/infrastructure/pg-cart-repository';
import { PgOrderRepository } from './orders/infrastructure/pg-order-repository';
import { CardPaymentMethod, PayPalPaymentMethod } from './payments/application/payment-methods';
import { CardProcessor, PayPalGateway } from './payments/application/ports';
import { PaymentsService } from './payments/application/payments-service';
import { GetPayment, ListPayments } from './payments/application/payment-queries';
import { createPaymentsRouter } from './payments/infrastructure/http/payments-router';
import { PgPaymentRepository } from './payments/infrastructure/pg-payment-repository';
import { StubCardProcessor } from './payments/infrastructure/stub-card-processor';
import { StubPayPalGateway } from './payments/infrastructure/stub-paypal-gateway';
import { InMemoryEventBus } from './infrastructure/events/in-memory-event-bus';
import { NotifyOrderCancelled } from './notifications/application/notify-order-cancelled';
import { NotificationSender } from './notifications/application/ports';
import { LoggingNotificationSender } from './notifications/infrastructure/logging-notification-sender';
import { subscribeToOrderEvents } from './notifications/infrastructure/order-events-subscriber';
import { UsersDirectoryAdapter } from './notifications/infrastructure/users-directory-adapter';
import { PgRefundRepository } from './payments/infrastructure/pg-refund-repository';
import { Clock, IdGenerator } from './shared/kernel/ports';
import { UserDirectory } from './users/application/user-directory';
import {
  AuthenticateToken,
  CreateUser,
  EnsureAdmin,
  LoginUser,
  RegisterUser,
} from './users/application/use-cases';
import { createUsersRouter } from './users/infrastructure/http/users-router';
import { HmacTokenService } from './users/infrastructure/hmac-token-service';
import { PgUserRepository } from './users/infrastructure/pg-user-repository';
import { ScryptPasswordHasher } from './users/infrastructure/scrypt-password-hasher';

export interface AppConfig {
  databaseUrl: string;
  tokenSecret: string;
  /** Overrides for tests. */
  clock?: Clock;
  cardProcessor?: CardProcessor;
  paypalGateway?: PayPalGateway;
  notificationSender?: NotificationSender;
}

export interface Application {
  app: Express;
  /** Provisions an administrator account (idempotent). */
  ensureAdmin(email: string, password: string, region: string): Promise<void>;
  /** Creates the schema if needed. */
  migrate(): Promise<void>;
  /** Raw pool, exposed for operational tasks (tests, health checks). */
  pool: Pool;
  close(): Promise<void>;
}

/**
 * Composition root: the only place that knows concrete adapters of every context
 * and wires them to the use cases.
 */
export function createApplication(config: AppConfig): Application {
  const pool = new Pool({ connectionString: config.databaseUrl });
  const db = new PgDatabase(pool);
  const clock: Clock = config.clock ?? { now: () => new Date() };
  const ids: IdGenerator = { next: () => randomUUID() };

  // ---- users ----
  const users = new PgUserRepository(db);
  const hasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService(config.tokenSecret, clock);
  const userDeps = { users, hasher, ids, clock };
  const register = new RegisterUser(userDeps);
  const login = new LoginUser({ users, hasher, tokens });
  const ensureAdminUseCase = new EnsureAdmin(userDeps);
  const authenticate = new AuthenticateToken({ users, tokens });

  // ---- catalog ----
  const products = new PgProductRepository(db);
  const catalogService = new CatalogService({ products, clock });

  // ---- payments ----
  const paymentRepository = new PgPaymentRepository(db);
  const refundRepository = new PgRefundRepository(db);
  const paymentsService = new PaymentsService({
    payments: paymentRepository,
    refunds: refundRepository,
    methods: [
      new CardPaymentMethod(config.cardProcessor ?? new StubCardProcessor()),
      new PayPalPaymentMethod(config.paypalGateway ?? new StubPayPalGateway()),
    ],
    ids,
    clock,
  });

  // ---- notifications (reacts to events of other contexts; reaches users through its own gateway) ----
  const events = new InMemoryEventBus();
  subscribeToOrderEvents(events, {
    orderCancelled: new NotifyOrderCancelled({
      recipients: new UsersDirectoryAdapter(new UserDirectory({ users })),
      sender: config.notificationSender ?? new LoggingNotificationSender(),
    }),
  });

  // ---- orders (talks to catalog and payments only through its gateways) ----
  const catalogGateway = new CatalogGatewayAdapter(catalogService);
  const paymentGateway = new PaymentGatewayAdapter(paymentsService);
  const carts = new PgCartRepository(db);
  const orders = new PgOrderRepository(db);
  const cartDeps = { carts, catalog: catalogGateway, tx: db };

  const authenticated = createAuthMiddleware(authenticate);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use(createUsersRouter({ register, login, createUser: new CreateUser(userDeps) }, authenticated));
  app.use(
    createPaymentsRouter(
      {
        list: new ListPayments({ payments: paymentRepository, refunds: refundRepository }),
        get: new GetPayment({ payments: paymentRepository, refunds: refundRepository }),
      },
      authenticated,
    ),
  );
  app.use(
    createCatalogRouter(
      {
        create: new CreateProduct({ products, ids, clock }),
        update: new UpdateProduct({ products, clock }),
        list: new ListProducts({ products }),
        get: new GetProduct({ products }),
      },
      authenticated,
    ),
  );
  app.use(
    createOrdersRouter(
      {
        getCart: new GetCart(cartDeps),
        addToCart: new AddToCart(cartDeps),
        setCartItemQuantity: new SetCartItemQuantity(cartDeps),
        removeFromCart: new RemoveFromCart(cartDeps),
        clearCart: new ClearCart(cartDeps),
        checkout: new Checkout({ carts, orders, catalog: catalogGateway, ids, clock, tx: db }),
        payOrder: new PayOrder({ orders, payments: paymentGateway, clock, tx: db }),
        cancelOrder: new CancelOrder({
          orders,
          catalog: catalogGateway,
          payments: paymentGateway,
          events,
          clock,
          tx: db,
        }),
        refundItems: new RefundOrderItems({ orders, catalog: catalogGateway, payments: paymentGateway, tx: db }),
        startAssembly: new StartOrderAssembly({ orders, clock, tx: db }),
        markDelivered: new MarkOrderDelivered({ orders, clock, tx: db }),
        listOrders: new ListOrders({ orders }),
        getOrder: new GetOrder({ orders }),
      },
      authenticated,
    ),
  );
  app.use(notFoundHandler);
  app.use(errorHandler);

  return {
    app,
    pool,
    migrate: () => migrate(pool),
    async ensureAdmin(email, password, region) {
      await ensureAdminUseCase.execute({ email, password, region });
    },
    close: () => pool.end(),
  };
}
