import express, { Express } from 'express';
import { Pool } from 'pg';
import { AppConfig } from './config';
import { createPool } from './infrastructure/persistence/pg';
import { PostgresUserRepository } from './infrastructure/persistence/postgresUserRepository';
import { PostgresProductRepository } from './infrastructure/persistence/postgresProductRepository';
import { PostgresCartRepository } from './infrastructure/persistence/postgresCartRepository';
import { PostgresOrderRepository } from './infrastructure/persistence/postgresOrderRepository';
import { PostgresPaymentRepository } from './infrastructure/persistence/postgresPaymentRepository';
import { PostgresRefundRepository } from './infrastructure/persistence/postgresRefundRepository';
import { LoggingNotificationService } from './infrastructure/notifications/loggingNotificationService';
import { ScryptPasswordHasher } from './infrastructure/auth/scryptPasswordHasher';
import { HmacTokenService } from './infrastructure/auth/hmacTokenService';
import { InProcessEventBus } from './infrastructure/events/inProcessEventBus';
import { MockPaymentGateway } from './infrastructure/payment/mockPaymentGateway';
import { MockPayPalGateway } from './infrastructure/payment/mockPayPalGateway';
import { RegisterUserUseCase } from './application/users/registerUser';
import { LoginUserUseCase } from './application/users/loginUser';
import { ListProductsUseCase } from './application/catalog/listProducts';
import { CreateProductUseCase } from './application/catalog/createProduct';
import { AdjustStockUseCase } from './application/catalog/adjustStock';
import { CatalogStockService } from './application/catalog/catalogStockService';
import { CatalogQueriesService } from './application/catalog/catalogQueriesService';
import { AddToCartUseCase, GetCartUseCase, RemoveFromCartUseCase } from './application/orders/cart';
import { CheckoutOrderUseCase } from './application/orders/checkoutOrder';
import { CancelOrderUseCase } from './application/orders/cancelOrder';
import { RefundOrderUseCase } from './application/orders/refundOrder';
import { MarkOrderDeliveredUseCase } from './application/orders/deliverOrder';
import { MarkAssemblyStartedUseCase } from './application/orders/startAssembly';
import { PaymentsRefundService } from './application/payments/paymentsRefundService';
import { GetMyOrdersUseCase, GetAllOrdersUseCase, GetOrderUseCase } from './application/orders/listOrders';
import { OrderRegionService } from './application/orders/orderRegionService';
import { MarkOrderPaidUseCase } from './application/orders/markOrderPaid';
import { PayOrderUseCase } from './application/payments/payOrder';
import { ListPaymentsUseCase, GetPaymentUseCase } from './application/payments/listPayments';
import { EVENT_ORDER_PAID, OrderPaidEvent } from './domain/shared/events';
import { AuthController } from './infrastructure/http/controllers/authController';
import { CatalogController } from './infrastructure/http/controllers/catalogController';
import { CartController } from './infrastructure/http/controllers/cartController';
import { OrderController } from './infrastructure/http/controllers/orderController';
import { PaymentController } from './infrastructure/http/controllers/paymentController';
import { buildRouter } from './infrastructure/http/routes';
import { errorHandler } from './infrastructure/http/errorHandler';

export interface AppContext {
  readonly app: Express;
  readonly pool: Pool;
  readonly eventBus: InProcessEventBus;
  readonly notifications: LoggingNotificationService;
}

/**
 * Composition root: wires domain + application layers with infrastructure adapters.
 * All dependencies are constructed here; everything below lives in ports.
 */
export function createApp(config: AppConfig): AppContext {
  // Infrastructure adapters
  const pool = createPool(config.databaseUrl);
  const userRepo = new PostgresUserRepository(pool);
  const productRepo = new PostgresProductRepository(pool);
  const cartRepo = new PostgresCartRepository(pool);
  const orderRepo = new PostgresOrderRepository(pool);
  const paymentRepo = new PostgresPaymentRepository(pool);
  const refundRepo = new PostgresRefundRepository(pool);
  const passwordHasher = new ScryptPasswordHasher();
  const tokenService = new HmacTokenService(config.authSecret, config.tokenTtlSeconds);
  const eventBus = new InProcessEventBus();
  const paymentGateway = new MockPaymentGateway();
  const paypalGateway = new MockPayPalGateway();
  const notifications = new LoggingNotificationService();

  // Orders context services (implement payments-declared port)
  const orderRegions = new OrderRegionService(orderRepo);

  // Payments context: refund service (implements orders-declared RefundService port)
  const refunds = new PaymentsRefundService(paymentRepo, refundRepo, paymentGateway, paypalGateway);

  // Catalog context services (implements orders-declared ports, keeps contexts decoupled)
  const stockManager = new CatalogStockService(productRepo);
  const catalogQueries = new CatalogQueriesService(productRepo);

  // Users context use cases
  const registerUser = new RegisterUserUseCase(userRepo, passwordHasher, tokenService);
  const loginUser = new LoginUserUseCase(userRepo, passwordHasher, tokenService);

  // Catalog context use cases
  const listProducts = new ListProductsUseCase(productRepo);
  const createProduct = new CreateProductUseCase(productRepo);
  const adjustStock = new AdjustStockUseCase(productRepo);

  // Orders context use cases
  const addToCart = new AddToCartUseCase(catalogQueries, cartRepo);
  const getCart = new GetCartUseCase(catalogQueries, cartRepo);
  const removeFromCart = new RemoveFromCartUseCase(cartRepo);
  const checkoutOrder = new CheckoutOrderUseCase(cartRepo, orderRepo, catalogQueries, stockManager);
  const cancelOrder = new CancelOrderUseCase(orderRepo, stockManager, refunds, notifications);
  const refundOrder = new RefundOrderUseCase(orderRepo, refunds, stockManager);
  const deliverOrder = new MarkOrderDeliveredUseCase(orderRepo);
  const startAssembly = new MarkAssemblyStartedUseCase(orderRepo);
  const myOrders = new GetMyOrdersUseCase(orderRepo);
  const allOrders = new GetAllOrdersUseCase(orderRepo);
  const getOrder = new GetOrderUseCase(orderRepo);
  const markOrderPaid = new MarkOrderPaidUseCase(orderRepo);

  // Payments context use cases
  const payOrder = new PayOrderUseCase(orderRepo, paymentRepo, paymentGateway, paypalGateway, eventBus);
  const listPayments = new ListPaymentsUseCase(paymentRepo, orderRegions);
  const getPayment = new GetPaymentUseCase(paymentRepo, orderRegions);

  // Cross-context wiring: payments → orders via domain event
  eventBus.subscribe<OrderPaidEvent>(EVENT_ORDER_PAID, async (event) => {
    await markOrderPaid.execute({ orderId: event.orderId });
  });

  // HTTP controllers
  const authController = new AuthController(registerUser, loginUser);
  const catalogController = new CatalogController(listProducts, createProduct, adjustStock);
  const cartController = new CartController(addToCart, getCart, removeFromCart);
  const orderController = new OrderController(checkoutOrder, cancelOrder, refundOrder, deliverOrder, startAssembly, myOrders, allOrders, getOrder);
  const paymentController = new PaymentController(payOrder, listPayments, getPayment);

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', buildRouter({
    authController,
    catalogController,
    cartController,
    orderController,
    paymentController,
    tokenService,
  }));
  app.use(errorHandler);

  return { app, pool, eventBus, notifications };
}
