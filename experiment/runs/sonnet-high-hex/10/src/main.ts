/**
 * Composition root: единственное место, где контексты соединяются друг с другом.
 * Здесь создаются адаптеры, подставляются в use cases и привязываются к HTTP.
 */
import { Pool } from 'pg';
import { createApp } from './app';
import { CatalogFacade } from './catalog/application/CatalogFacade';
import { CreateProduct, GetProduct, ListProducts, UpdateProduct } from './catalog/application/useCases';
import { PgProductRepository } from './catalog/infrastructure/PgProductRepository';
import { createCatalogRouter } from './catalog/infrastructure/http/catalogRouter';
import { loadConfig } from './config';
import { AddToCart, GetCart, RemoveFromCart, SetCartItemQuantity } from './orders/application/cartUseCases';
import {
  CancelOrder,
  Checkout,
  GetOrder,
  ListOrders,
  MarkOrderDelivered,
  OrdersFacade,
  RefundOrderItems,
  StartOrderAssembly,
} from './orders/application/orderUseCases';
import { PaymentEventHandlers } from './orders/application/paymentEventHandlers';
import { CatalogGatewayAdapter } from './orders/infrastructure/CatalogGatewayAdapter';
import { PgCartRepository } from './orders/infrastructure/PgCartRepository';
import { PgOrderRepository } from './orders/infrastructure/PgOrderRepository';
import { createOrdersRouter } from './orders/infrastructure/http/ordersRouter';
import { GetPayment, ListPayments, PayOrder } from './payments/application/PayOrder';
import { OrderPaymentAdapter } from './payments/infrastructure/OrderPaymentAdapter';
import { PgPaymentRepository } from './payments/infrastructure/PgPaymentRepository';
import { StubCardGateway } from './payments/infrastructure/StubCardGateway';
import { PayPalProcessor } from './payments/infrastructure/paypal/PayPalProcessor';
import { StubPayPalClient } from './payments/infrastructure/paypal/StubPayPalClient';
import { createPaymentsRouter } from './payments/infrastructure/http/paymentsRouter';
import { authenticate } from './shared/http/http';
import { InMemoryEventBus } from './shared/infrastructure/InMemoryEventBus';
import { ConsoleLogger, SystemClock, UuidGenerator } from './shared/infrastructure/SystemAdapters';
import { OrderNotificationHandlers } from './notifications/application/OrderNotificationHandlers';
import { ConsoleNotificationSender } from './notifications/infrastructure/ConsoleNotificationSender';
import { UsersContactDirectory } from './notifications/infrastructure/UsersContactDirectory';
import { RefundOrderPayment } from './payments/application/RefundOrderPayment';
import { PgRefundRepository } from './payments/infrastructure/PgRefundRepository';
import { PgDatabase } from './shared/infrastructure/pg/PgDatabase';
import {
  AuthenticateToken,
  CreateStaffUser,
  EnsureAdminUser,
  GetCurrentUser,
  LoginUser,
  RegisterUser,
  UsersFacade,
} from './users/application/useCases';
import { HmacTokenService } from './users/infrastructure/HmacTokenService';
import { PgUserRepository } from './users/infrastructure/PgUserRepository';
import { ScryptPasswordHasher } from './users/infrastructure/ScryptPasswordHasher';
import { createUsersRouter } from './users/infrastructure/http/usersRouter';

async function main(): Promise<void> {
  const config = loadConfig();

  // ----- общая инфраструктура -----
  const db = new PgDatabase(new Pool({ connectionString: config.databaseUrl }));
  const clock = new SystemClock();
  const ids = new UuidGenerator();
  const events = new InMemoryEventBus();

  // ----- users -----
  const userRepository = new PgUserRepository(db);
  const hasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService(config.authSecret, config.tokenTtlSeconds, clock);
  const registerUser = new RegisterUser(userRepository, hasher, ids, clock);
  const authenticator = new AuthenticateToken(tokens, userRepository);
  const auth = authenticate(authenticator);

  // ----- catalog -----
  const productRepository = new PgProductRepository(db);
  const catalogFacade = new CatalogFacade(productRepository, clock);

  // ----- orders -----
  const orderRepository = new PgOrderRepository(db);
  const cartRepository = new PgCartRepository(db);
  const catalogGateway = new CatalogGatewayAdapter(catalogFacade);
  const ordersFacade = new OrdersFacade(orderRepository, db);
  new PaymentEventHandlers(orderRepository, catalogGateway, db, events, clock).register(events);

  // ----- payments -----
  const paymentRepository = new PgPaymentRepository(db);
  // Способы оплаты: новый способ = новый PaymentProcessor в этом списке
  const processors = [new StubCardGateway(), new PayPalProcessor(new StubPayPalClient())];
  const payOrder = new PayOrder(paymentRepository, new OrderPaymentAdapter(ordersFacade), processors, events, ids, clock);
  new RefundOrderPayment(paymentRepository, new PgRefundRepository(db), processors, events, ids, clock).register(events);

  // ----- notifications -----
  new OrderNotificationHandlers(
    new UsersContactDirectory(new UsersFacade(userRepository)),
    new ConsoleNotificationSender(),
    new ConsoleLogger(),
  ).register(events);

  // ----- HTTP -----
  const app = createApp({
    users: createUsersRouter({
      registerUser,
      loginUser: new LoginUser(userRepository, hasher, tokens),
      getCurrentUser: new GetCurrentUser(userRepository),
      createStaffUser: new CreateStaffUser(registerUser),
      auth,
    }),
    catalog: createCatalogRouter({
      createProduct: new CreateProduct(productRepository, ids, clock),
      updateProduct: new UpdateProduct(productRepository, clock),
      listProducts: new ListProducts(productRepository),
      getProduct: new GetProduct(productRepository),
      auth,
    }),
    orders: createOrdersRouter({
      getCart: new GetCart(cartRepository, catalogGateway),
      addToCart: new AddToCart(cartRepository, catalogGateway),
      setCartItemQuantity: new SetCartItemQuantity(cartRepository, catalogGateway),
      removeFromCart: new RemoveFromCart(cartRepository, catalogGateway),
      checkout: new Checkout(cartRepository, orderRepository, catalogGateway, db, ids, clock),
      cancelOrder: new CancelOrder(orderRepository, catalogGateway, db, events, clock),
      refundOrderItems: new RefundOrderItems(orderRepository, catalogGateway, db, events, ids, clock),
      startOrderAssembly: new StartOrderAssembly(orderRepository, db, clock),
      markOrderDelivered: new MarkOrderDelivered(orderRepository, db, clock),
      getOrder: new GetOrder(orderRepository),
      listOrders: new ListOrders(orderRepository),
      auth,
    }),
    payments: createPaymentsRouter({
      payOrder,
      getPayment: new GetPayment(paymentRepository),
      listPayments: new ListPayments(paymentRepository),
      auth,
    }),
  });

  if (config.adminEmail && config.adminPassword && config.adminRegion) {
    await new EnsureAdminUser(userRepository, registerUser).execute({
      email: config.adminEmail,
      password: config.adminPassword,
      region: config.adminRegion,
    });
  }

  const server = app.listen(config.port, () => {
    console.log(`Listening on port ${config.port}`);
  });

  const shutdown = (): void => {
    server.close(() => {
      db.close().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
