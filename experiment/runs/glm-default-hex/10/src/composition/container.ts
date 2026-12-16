import { Pool } from 'pg';
import { Router } from 'express';
import { AppConfig, loadConfig } from '../shared/infrastructure/config';
import { createPostgresPool } from '../shared/infrastructure/postgres/pool';
import { ensureSchema } from '../shared/infrastructure/postgres/schema';
import { CryptoIdGenerator } from '../shared/infrastructure/id-generator/crypto-id-generator';
import { InMemoryEventBus } from '../shared/infrastructure/event-bus/in-memory-event-bus';
import { ScryptPasswordHasher } from '../shared/infrastructure/auth/scrypt-password-hasher';
import { Hs256TokenService } from '../shared/infrastructure/auth/jwt-token-service';
import { requireAdmin, requireAuth } from '../shared/presentation/http/auth';

// users
import { PostgresUserRepository } from '../contexts/users/infrastructure/postgres-user-repository';
import { LoginUser, RegisterUser } from '../contexts/users/application/use-cases/authentication';
import { UsersController } from '../contexts/users/presentation/http/users-controller';
import { buildUsersRoutes } from '../contexts/users/presentation/http/users-routes';

// catalog
import { PostgresProductRepository } from '../contexts/catalog/infrastructure/postgres-product-repository';
import { CatalogService } from '../contexts/catalog/application/catalog-service';
import { CreateProduct, GetProduct, ListProducts } from '../contexts/catalog/application/use-cases/products';
import { ProductsController } from '../contexts/catalog/presentation/http/products-controller';
import { buildCatalogRoutes } from '../contexts/catalog/presentation/http/catalog-routes';

// payments
import { PostgresPaymentRepository } from '../contexts/payments/infrastructure/postgres-payment-repository';
import { PostgresRefundRepository } from '../contexts/payments/infrastructure/postgres-refund-repository';
import { FakeCardGateway } from '../contexts/payments/infrastructure/fake-card-gateway';
import { FakePaypalGateway } from '../contexts/payments/infrastructure/fake-paypal-gateway';
import { PayOrderByCard } from '../contexts/payments/application/use-cases/pay-order';
import {
  CapturePaypalPayment,
  InitiatePaypalPayment,
} from '../contexts/payments/application/use-cases/paypal-payments';
import { GetPayment, ListPayments } from '../contexts/payments/application/use-cases/payment-queries';
import { RefundService } from '../contexts/payments/application/refund-service';
import { PaymentsController } from '../contexts/payments/presentation/http/payments-controller';
import { buildPaymentsRoutes } from '../contexts/payments/presentation/http/payments-routes';

// orders
import { PostgresCartRepository } from '../contexts/orders/infrastructure/postgres-cart-repository';
import { PostgresOrderRepository } from '../contexts/orders/infrastructure/postgres-order-repository';
import { ViewCart, AddToCart, UpdateCartItem, RemoveCartItem } from '../contexts/orders/application/use-cases/cart';
import { CancelOrder, DeliverOrder, GetOrder, ListOrders, PlaceOrder, RefundOrderItems, StartPacking } from '../contexts/orders/application/use-cases/ordering';
import { OnPaymentSucceeded } from '../contexts/orders/application/event-handlers/on-payment-succeeded';
import { CartController } from '../contexts/orders/presentation/http/cart-controller';
import { OrdersController } from '../contexts/orders/presentation/http/orders-controller';
import { buildOrdersRoutes } from '../contexts/orders/presentation/http/orders-routes';

// notifications
import { StubNotificationSender } from '../contexts/notifications/infrastructure/stub-notification-sender';
import { OnOrderCanceled } from '../contexts/notifications/application/event-handlers/on-order-canceled';

// cross-context glue adapters
import { CatalogGatewayAdapter } from './adapters/catalog-gateway-adapter';
import { OrderGatewayAdapter } from './adapters/order-gateway-adapter';
import { RefundGatewayAdapter } from './adapters/refund-gateway-adapter';

export interface Container {
  config: AppConfig;
  pool: Pool;
  routers: Router[];
}

/**
 * Composition root: the only place where concrete implementations are chosen
 * and ports are bound to adapters. Contexts never import each other's
 * internals — they meet here (via adapters) and via the event bus.
 */
export async function buildContainer(): Promise<Container> {
  const config = loadConfig();
  const pool = createPostgresPool(config.databaseUrl);
  await ensureSchema(pool);

  const ids = new CryptoIdGenerator();
  const eventBus = new InMemoryEventBus();

  // ---------- users ----------
  const userRepository = new PostgresUserRepository(pool);
  const passwordHasher = new ScryptPasswordHasher();
  const tokenService = new Hs256TokenService(config.jwtSecret);
  const registerUser = new RegisterUser(userRepository, passwordHasher, tokenService, ids, {
    admins: config.adminEmails,
    managers: config.managerEmails,
    supports: config.supportEmails,
  });
  const loginUser = new LoginUser(userRepository, passwordHasher, tokenService);
  const authMiddleware = requireAuth(tokenService);

  // ---------- catalog ----------
  const productRepository = new PostgresProductRepository(pool);
  const catalogApi = new CatalogService(productRepository);
  const createProduct = new CreateProduct(productRepository, ids);
  const listProducts = new ListProducts(productRepository);
  const getProduct = new GetProduct(productRepository);

  // ---------- payments ----------
  const paymentRepository = new PostgresPaymentRepository(pool);
  const refundRepository = new PostgresRefundRepository(pool);
  const orderGateway = new OrderGatewayAdapter(orderRepository);
  const cardGateway = new FakeCardGateway();
  const paypalGateway = new FakePaypalGateway();
  const payOrderByCard = new PayOrderByCard(orderGateway, paymentRepository, cardGateway, eventBus, ids);
  const initiatePaypalPayment = new InitiatePaypalPayment(orderGateway, paymentRepository, paypalGateway, ids);
  const capturePaypalPayment = new CapturePaypalPayment(orderGateway, paymentRepository, paypalGateway, eventBus);
  const refundApi = new RefundService(paymentRepository, refundRepository, cardGateway, paypalGateway, ids);
  const listPayments = new ListPayments(paymentRepository);
  const getPayment = new GetPayment(paymentRepository);

  // ---------- orders ----------
  const cartRepository = new PostgresCartRepository(pool);
  const orderRepository = new PostgresOrderRepository(pool);
  const catalogGateway = new CatalogGatewayAdapter(catalogApi);
  const refundGateway = new RefundGatewayAdapter(refundApi);
  const viewCart = new ViewCart(cartRepository, catalogGateway);
  const addToCart = new AddToCart(cartRepository, catalogGateway);
  const updateCartItem = new UpdateCartItem(cartRepository, catalogGateway);
  const removeCartItem = new RemoveCartItem(cartRepository);
  const placeOrder = new PlaceOrder(cartRepository, orderRepository, catalogGateway, ids);
  const cancelOrder = new CancelOrder(orderRepository, catalogGateway, refundGateway, eventBus);
  const deliverOrder = new DeliverOrder(orderRepository);
  const startPacking = new StartPacking(orderRepository);
  const refundOrderItems = new RefundOrderItems(orderRepository, catalogGateway, refundGateway);
  const getOrder = new GetOrder(orderRepository);
  const listOrders = new ListOrders(orderRepository);
  const paymentSucceededHandler = new OnPaymentSucceeded(orderRepository);
  eventBus.subscribe(OnPaymentSucceeded.eventName, (event) => paymentSucceededHandler.handle(event));

  // ---------- notifications ----------
  const notificationSender = new StubNotificationSender();
  const orderCanceledHandler = new OnOrderCanceled(notificationSender);
  eventBus.subscribe(OnOrderCanceled.eventName, (event) => orderCanceledHandler.handle(event));

  const routers = [
    // payments first: POST /orders/:orderId/payment must win over /orders/:id
    buildPaymentsRoutes({
      controller: new PaymentsController(
        payOrderByCard,
        initiatePaypalPayment,
        capturePaypalPayment,
        listPayments,
        getPayment,
      ),
      requireAuth: authMiddleware,
    }),
    buildOrdersRoutes({
      controller: new OrdersController(
        placeOrder,
        cancelOrder,
        getOrder,
        listOrders,
        deliverOrder,
        startPacking,
        refundOrderItems,
      ),
      cartController: new CartController(viewCart, addToCart, updateCartItem, removeCartItem),
      requireAuth: authMiddleware,
    }),
    buildCatalogRoutes({
      controller: new ProductsController(createProduct, listProducts, getProduct),
      requireAuth: authMiddleware,
      requireAdmin,
    }),
    buildUsersRoutes({
      controller: new UsersController(registerUser, loginUser),
      requireAuth: authMiddleware,
    }),
  ];

  return { config, pool, routers };
}
