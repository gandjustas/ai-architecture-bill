import express from 'express';
import { InMemoryEventBus } from './shared/infrastructure/in-memory-event-bus';
import { errorMiddleware } from './shared/infrastructure/http/error-middleware';
import { createPool } from './infrastructure/db/pool';
import { migrate } from './infrastructure/db/migrate';

import { PgUserRepository } from './contexts/users/infrastructure/pg-user-repository';
import { ScryptPasswordHasher } from './contexts/users/infrastructure/scrypt-password-hasher';
import { HmacTokenService } from './contexts/users/infrastructure/hmac-token-service';
import { RegisterUser } from './contexts/users/application/use-cases/register-user';
import { Login } from './contexts/users/application/use-cases/login';
import { Authenticate } from './contexts/users/application/use-cases/authenticate';
import { EnsureAdmin } from './contexts/users/application/use-cases/ensure-admin';
import { ChangeUserRole } from './contexts/users/application/use-cases/change-user-role';
import {
  requireAdmin,
  requireAuth,
  requireManagerOrAdmin,
} from './contexts/users/infrastructure/http/auth-middleware';
import { usersRouter } from './contexts/users/infrastructure/http/users-router';

import { PgProductRepository } from './contexts/catalog/infrastructure/pg-product-repository';
import { ListProducts } from './contexts/catalog/application/use-cases/list-products';
import { GetProduct } from './contexts/catalog/application/use-cases/get-product';
import { CreateProduct } from './contexts/catalog/application/use-cases/create-product';
import { RestockProduct } from './contexts/catalog/application/use-cases/restock-product';
import { GetProductsInfo } from './contexts/catalog/application/use-cases/get-products-info';
import { ReserveStock } from './contexts/catalog/application/use-cases/reserve-stock';
import { ReleaseStock } from './contexts/catalog/application/use-cases/release-stock';
import { CatalogFacade } from './contexts/catalog/application/catalog-facade';
import { catalogRouter } from './contexts/catalog/infrastructure/http/catalog-router';

import { PgCartRepository } from './contexts/orders/infrastructure/pg-cart-repository';
import { PgOrderRepository } from './contexts/orders/infrastructure/pg-order-repository';
import { CatalogAdapter } from './contexts/orders/infrastructure/catalog-adapter';
import { GetCart } from './contexts/orders/application/use-cases/get-cart';
import { SetCartItem } from './contexts/orders/application/use-cases/set-cart-item';
import { RemoveCartItem } from './contexts/orders/application/use-cases/remove-cart-item';
import { Checkout } from './contexts/orders/application/use-cases/checkout';
import { CancelOrder } from './contexts/orders/application/use-cases/cancel-order';
import { ListOrders } from './contexts/orders/application/use-cases/list-orders';
import { GetOrder } from './contexts/orders/application/use-cases/get-order';
import { MarkOrderPaid } from './contexts/orders/application/use-cases/mark-order-paid';
import { MarkOrderDelivered } from './contexts/orders/application/use-cases/mark-order-delivered';
import { StartOrderAssembly } from './contexts/orders/application/use-cases/start-order-assembly';
import { RefundOrderItems } from './contexts/orders/application/use-cases/refund-order-items';
import { PaymentsAdapter } from './contexts/orders/infrastructure/payments-adapter';
import { StubOrderNotifier } from './contexts/orders/infrastructure/stub-order-notifier';
import { GetOrderForPayment } from './contexts/orders/application/use-cases/get-order-for-payment';
import { OrdersFacade } from './contexts/orders/application/orders-facade';
import {
  ORDER_FULLY_PAID_EVENT,
  OrderFullyPaidEvent,
  OrderFullyPaidHandler,
} from './contexts/orders/application/payment-event-handler';
import { cartRouter } from './contexts/orders/infrastructure/http/cart-router';
import { ordersRouter } from './contexts/orders/infrastructure/http/orders-router';

import { PgPaymentRepository } from './contexts/payments/infrastructure/pg-payment-repository';
import { PgRefundRepository } from './contexts/payments/infrastructure/pg-refund-repository';
import { PaymentsFacade } from './contexts/payments/application/payments-facade';
import { ProviderRefunder } from './contexts/payments/application/provider-refunder';
import { RefundOrderPayment } from './contexts/payments/application/use-cases/refund-order-payment';
import { RefundOrderAmount } from './contexts/payments/application/use-cases/refund-order-amount';
import { StubPaymentGateway } from './contexts/payments/infrastructure/stub-payment-gateway';
import { StubPayPalGateway } from './contexts/payments/infrastructure/stub-paypal-gateway';
import { OrdersAdapter } from './contexts/payments/infrastructure/orders-adapter';
import { PaymentRecorder } from './contexts/payments/application/payment-recorder';
import { PayOrderByCard } from './contexts/payments/application/use-cases/pay-order';
import { PayOrderViaPayPal } from './contexts/payments/application/use-cases/pay-order-via-paypal';
import { ListOrderPayments } from './contexts/payments/application/use-cases/list-order-payments';
import { paymentsRouter } from './contexts/payments/infrastructure/http/payments-router';

async function main(): Promise<void> {
  try {
    process.loadEnvFile();
  } catch {
    // .env is optional
  }

  const databaseUrl = process.env.DATABASE_URL;
  const tokenSecret = process.env.TOKEN_SECRET;
  if (!databaseUrl || !tokenSecret) {
    throw new Error('DATABASE_URL and TOKEN_SECRET environment variables are required');
  }
  const port = Number(process.env.PORT ?? 3000);
  const tokenTtlSeconds = Number(process.env.TOKEN_TTL_SECONDS ?? 86400);

  const pool = createPool(databaseUrl);
  await migrate(pool);

  // users context
  const userRepository = new PgUserRepository(pool);
  const passwordHasher = new ScryptPasswordHasher();
  const tokenService = new HmacTokenService(tokenSecret, tokenTtlSeconds);
  const registerUser = new RegisterUser(userRepository, passwordHasher);
  const login = new Login(userRepository, passwordHasher, tokenService);
  const authenticate = new Authenticate(tokenService);
  const changeUserRole = new ChangeUserRole(userRepository);

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await new EnsureAdmin(userRepository, passwordHasher).execute({
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD,
      region: process.env.ADMIN_REGION ?? 'default',
    });
  }

  // catalog context
  const productRepository = new PgProductRepository(pool);
  const listProducts = new ListProducts(productRepository);
  const getProduct = new GetProduct(productRepository);
  const createProduct = new CreateProduct(productRepository);
  const restockProduct = new RestockProduct(productRepository);
  const catalogApi = new CatalogFacade(
    new GetProductsInfo(productRepository),
    new ReserveStock(productRepository),
    new ReleaseStock(productRepository)
  );

  // payments context: repositories and provider gateways (shared by charging and refunds)
  const paymentRepository = new PgPaymentRepository(pool);
  const refundRepository = new PgRefundRepository(pool);
  const cardGateway = new StubPaymentGateway();
  const paypalGateway = new StubPayPalGateway();
  const eventBus = new InMemoryEventBus();
  const paymentRecorder = new PaymentRecorder(paymentRepository, eventBus);
  const providerRefunder = new ProviderRefunder(cardGateway, paypalGateway);
  const paymentsApi = new PaymentsFacade(
    new RefundOrderPayment(paymentRepository, refundRepository, providerRefunder),
    new RefundOrderAmount(paymentRepository, refundRepository, providerRefunder)
  );

  // orders context (talks to catalog and payments only through its own ports)
  const cartRepository = new PgCartRepository(pool);
  const orderRepository = new PgOrderRepository(pool);
  const catalogPort = new CatalogAdapter(catalogApi);
  const getCart = new GetCart(cartRepository);
  const setCartItem = new SetCartItem(cartRepository, catalogPort);
  const removeCartItem = new RemoveCartItem(cartRepository);
  const checkout = new Checkout(cartRepository, orderRepository, catalogPort);
  const cancelOrder = new CancelOrder(
    orderRepository,
    catalogPort,
    refundPort,
    new StubOrderNotifier()
  );
  const listOrders = new ListOrders(orderRepository);
  const getOrder = new GetOrder(orderRepository);
  const markOrderPaid = new MarkOrderPaid(orderRepository);
  const markOrderDelivered = new MarkOrderDelivered(orderRepository);
  const startOrderAssembly = new StartOrderAssembly(orderRepository);
  const refundPort = new PaymentsAdapter(paymentsApi);
  const refundOrderItems = new RefundOrderItems(orderRepository, catalogPort, refundPort);
  const ordersApi = new OrdersFacade(new GetOrderForPayment(orderRepository));

  // payments use cases (talk to orders through their own port and publish events)
  const ordersPort = new OrdersAdapter(ordersApi);
  const payOrderByCard = new PayOrderByCard(
    ordersPort,
    paymentRepository,
    cardGateway,
    paymentRecorder
  );
  const payOrderViaPayPal = new PayOrderViaPayPal(
    ordersPort,
    paymentRepository,
    paypalGateway,
    paymentRecorder
  );
  const listOrderPayments = new ListOrderPayments(ordersPort, paymentRepository);

  const orderFullyPaidHandler = new OrderFullyPaidHandler(markOrderPaid);
  eventBus.subscribe<OrderFullyPaidEvent>(ORDER_FULLY_PAID_EVENT, (event) =>
    orderFullyPaidHandler.handle(event)
  );

  const app = express();
  app.use(express.json());

  const auth = requireAuth(authenticate);
  app.use(
    '/api',
    usersRouter({ registerUser, login, changeUserRole, requireAuth: auth, requireAdmin })
  );
  app.use('/api', catalogRouter({ listProducts, getProduct, createProduct, restockProduct, requireAuth: auth, requireAdmin }));
  app.use('/api', auth, cartRouter({ getCart, setCartItem, removeCartItem }));
  app.use(
    '/api',
    auth,
    ordersRouter({
      checkout,
      listOrders,
      getOrder,
      cancelOrder,
      markOrderDelivered,
      startOrderAssembly,
      refundOrderItems,
      requireAdmin,
      requireManagerOrAdmin,
    })
  );
  app.use('/api', auth, paymentsRouter({ payOrderByCard, payOrderViaPayPal, listOrderPayments }));

  app.use(errorMiddleware);

  const server = app.listen(port, () => {
    console.log(`Shop service listening on port ${port}`);
  });

  const shutdown = () => {
    server.close(() => {
      pool.end().then(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
