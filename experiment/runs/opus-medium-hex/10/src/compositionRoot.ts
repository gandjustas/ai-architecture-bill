/**
 * Корень композиции: единственное место, где адаптеры соединяются с портами
 * и контексты соединяются друг с другом через свои контракты.
 */
import express, { Express } from 'express';
import { Pool } from 'pg';
import { AppConfig } from './config';
import { parseRegion } from './shared/domain/region';
import { Database, PgTransactionRunner } from './shared/infrastructure/database';
import { InProcessEventBus } from './shared/infrastructure/inProcessEventBus';
import { SystemClock, UuidGenerator } from './shared/infrastructure/system';
import { createAuthMiddleware, errorHandler } from './shared/infrastructure/http/http';

// users
import { AuthService } from './users/application/authApi';
import { CreateUserByAdmin, EnsureAdminExists, GetCurrentUser, LoginUser, RegisterCustomer } from './users/application/useCases';
import { PgUserRepository } from './users/infrastructure/pgUserRepository';
import { ScryptPasswordHasher } from './users/infrastructure/scryptPasswordHasher';
import { HmacTokenService } from './users/infrastructure/hmacTokenService';
import { usersRouter } from './users/infrastructure/http/usersRouter';

// catalog
import { CatalogService } from './catalog/application/catalogApi';
import { CreateProduct, GetProduct, ListProducts, UpdateProduct } from './catalog/application/useCases';
import { PgProductRepository } from './catalog/infrastructure/pgProductRepository';
import { catalogRouter } from './catalog/infrastructure/http/catalogRouter';

// orders
import { AddItemToCart, ChangeCartItemQuantity, ClearCart, GetCart, RemoveItemFromCart } from './orders/application/cartUseCases';
import {
  CancelOrder,
  GetOrder,
  ListOrders,
  MarkOrderDelivered,
  StartOrderAssembly,
  RecordOrderPayment,
  PlaceOrder,
  ReturnOrderItems,
} from './orders/application/orderUseCases';
import { OrdersPaymentService } from './orders/application/ordersPaymentApi';
import { PgCartRepository } from './orders/infrastructure/pgCartRepository';
import { PgOrderRepository } from './orders/infrastructure/pgOrderRepository';
import { CatalogGatewayAdapter } from './orders/infrastructure/catalogGatewayAdapter';
import { subscribeOrdersToPaymentEvents } from './orders/infrastructure/paymentEventsSubscriber';
import { ordersRouter } from './orders/infrastructure/http/ordersRouter';

// payments
import {
  CapturePayPalPayment,
  ListOrderPayments,
  ListOrderRefunds,
  PayByCard,
  RefundPayment,
  StartPayPalPayment,
} from './payments/application/useCases';
import { PgPaymentRepository } from './payments/infrastructure/pgPaymentRepository';
import { PgRefundRepository } from './payments/infrastructure/pgRefundRepository';
import { subscribePaymentsToOrderEvents } from './payments/infrastructure/orderEventsSubscriber';
import { StubCardPaymentGateway } from './payments/infrastructure/stubPaymentGateway';
import { FakePayPalApi } from './payments/infrastructure/paypal/payPalApi';
import { PayPalGatewayAdapter } from './payments/infrastructure/paypal/payPalGatewayAdapter';
import { OrdersGatewayAdapter } from './payments/infrastructure/ordersGatewayAdapter';
import { paymentsRouter } from './payments/infrastructure/http/paymentsRouter';

// notifications
import { NotifyOrderCancelled, NotifyRefundIssued } from './notifications/application/useCases';
import { ConsoleNotificationSender } from './notifications/infrastructure/consoleNotificationSender';
import { UserDirectoryAdapter } from './notifications/infrastructure/userDirectoryAdapter';
import { subscribeNotifications } from './notifications/infrastructure/eventSubscriptions';
import { UserDirectoryService } from './users/application/userDirectory';

export interface Application {
  http: Express;
  bootstrap(): Promise<void>;
  shutdown(): Promise<void>;
}

export function buildApplication(config: AppConfig): Application {
  // --- общая инфраструктура -------------------------------------------
  const db = new Database(new Pool({ connectionString: config.databaseUrl }));
  const tx = new PgTransactionRunner(db);
  const bus = new InProcessEventBus();
  const ids = new UuidGenerator();
  const clock = new SystemClock();

  // --- users -----------------------------------------------------------
  const userRepo = new PgUserRepository(db);
  const hasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService(config.authSecret, config.tokenTtlSeconds, clock);
  const authApi = new AuthService(tokens, userRepo);
  const requireAuth = createAuthMiddleware((token) => authApi.authenticate(token));
  const ensureAdmin = new EnsureAdminExists(userRepo, hasher, ids, clock);

  // --- catalog ---------------------------------------------------------
  const productRepo = new PgProductRepository(db);
  const catalogApi = new CatalogService(productRepo, tx, clock);

  // --- orders ----------------------------------------------------------
  const cartRepo = new PgCartRepository(db);
  const orderRepo = new PgOrderRepository(db);
  const catalogGateway = new CatalogGatewayAdapter(catalogApi);
  const ordersPaymentApi = new OrdersPaymentService(orderRepo, tx);
  subscribeOrdersToPaymentEvents(bus, new RecordOrderPayment(orderRepo, bus, tx, clock));

  // --- payments --------------------------------------------------------
  const paymentRepo = new PgPaymentRepository(db);
  const ordersGateway = new OrdersGatewayAdapter(ordersPaymentApi);
  const cardGateway = new StubCardPaymentGateway();
  // Заменить FakePayPalApi на HTTP-клиент PayPal можно без изменений в домене и use cases.
  const payPalGateway = new PayPalGatewayAdapter(new FakePayPalApi());
  const refundRepo = new PgRefundRepository(db);

  // --- notifications ---------------------------------------------------
  // Подписываются раньше payments, чтобы письмо «заказ отменён» шло перед
  // письмом «деньги возвращены». Отправка в любом случае происходит только
  // после фиксации транзакции; при неудачном возврате письма не уходят.
  const recipients = new UserDirectoryAdapter(new UserDirectoryService(userRepo));
  const sender = new ConsoleNotificationSender();
  subscribeNotifications(bus, {
    orderCancelled: new NotifyOrderCancelled(recipients, sender, tx),
    refundIssued: new NotifyRefundIssued(recipients, sender, tx),
  });

  // Возврат денег выполняется в транзакции отмены заказа или возврата части позиций.
  subscribePaymentsToOrderEvents(
    bus,
    new RefundPayment(paymentRepo, refundRepo, cardGateway, payPalGateway, bus, tx, ids, clock),
  );

  // --- HTTP ------------------------------------------------------------
  const http = express();
  http.use(express.json({ limit: '100kb' }));
  http.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  http.use(
    usersRouter({
      registerCustomer: new RegisterCustomer(userRepo, hasher, ids, clock),
      createUserByAdmin: new CreateUserByAdmin(userRepo, hasher, ids, clock),
      loginUser: new LoginUser(userRepo, hasher, tokens),
      getCurrentUser: new GetCurrentUser(userRepo),
      requireAuth,
    }),
  );
  http.use(
    catalogRouter({
      createProduct: new CreateProduct(productRepo, ids, clock),
      updateProduct: new UpdateProduct(productRepo, tx, clock),
      listProducts: new ListProducts(productRepo),
      getProduct: new GetProduct(productRepo),
      requireAuth,
    }),
  );
  // payments монтируется раньше orders, чтобы /orders/:id/payment не проходил
  // аутентификацию дважды.
  http.use(
    paymentsRouter({
      payByCard: new PayByCard(ordersGateway, cardGateway, paymentRepo, bus, tx, ids, clock),
      startPayPalPayment: new StartPayPalPayment(ordersGateway, payPalGateway, paymentRepo, bus, tx, ids, clock),
      capturePayPalPayment: new CapturePayPalPayment(ordersGateway, payPalGateway, paymentRepo, bus, tx, clock),
      listOrderPayments: new ListOrderPayments(ordersGateway, paymentRepo),
      listOrderRefunds: new ListOrderRefunds(ordersGateway, refundRepo),
      requireAuth,
      publicBaseUrl: config.publicBaseUrl,
    }),
  );
  http.use(
    ordersRouter({
      getCart: new GetCart(cartRepo, catalogGateway),
      addItemToCart: new AddItemToCart(cartRepo, catalogGateway, tx),
      changeCartItemQuantity: new ChangeCartItemQuantity(cartRepo, catalogGateway, tx),
      removeItemFromCart: new RemoveItemFromCart(cartRepo, catalogGateway, tx),
      clearCart: new ClearCart(cartRepo),
      placeOrder: new PlaceOrder(cartRepo, orderRepo, catalogGateway, bus, tx, ids, clock),
      cancelOrder: new CancelOrder(orderRepo, catalogGateway, bus, tx, clock),
      startOrderAssembly: new StartOrderAssembly(orderRepo, bus, tx, clock),
      markOrderDelivered: new MarkOrderDelivered(orderRepo, bus, tx, clock),
      returnOrderItems: new ReturnOrderItems(orderRepo, catalogGateway, bus, tx, ids, clock),
      listOrders: new ListOrders(orderRepo),
      getOrder: new GetOrder(orderRepo),
      requireAuth,
    }),
  );
  http.use((_req, res) => {
    res.status(404).json({ error: { code: 'ROUTE_NOT_FOUND', message: 'Маршрут не найден' } });
  });
  http.use(errorHandler);

  return {
    http,
    async bootstrap() {
      if (config.admin) {
        await ensureAdmin.execute({ ...config.admin, region: parseRegion(config.admin.region, 'ADMIN_REGION') });
      }
    },
    shutdown: () => db.close(),
  };
}
