import express, { Express } from 'express';
import { Pool } from 'pg';
import { CatalogFacade } from '../catalog/application/public-api';
import {
  CreateProduct, GetProduct, ListProducts, ReleaseStock, ReserveStock, UpdateProduct,
} from '../catalog/application/use-cases/productUseCases';
import { createCatalogRouter } from '../catalog/infrastructure/http/catalogRouter';
import { PgProductRepository } from '../catalog/infrastructure/pg/PgProductRepository';
import {
  OrdersFacade, PAYMENT_REFUNDED, PAYMENT_SUCCEEDED, PaymentRefundedEvent, PaymentSucceededEvent,
} from '../orders/application/public-api';
import { AddToCart, GetCart, RemoveFromCart } from '../orders/application/use-cases/cartUseCases';
import {
  CancelOrder, Checkout, GetOrder, ListOrders, MarkOrderDelivered, MarkOrderPaid, NotifyRefund, ReturnOrderItems, StartOrderAssembly,
} from '../orders/application/use-cases/orderUseCases';
import { StubCustomerNotifier } from '../orders/infrastructure/StubCustomerNotifier';
import { OrderCancelledEvent, OrderItemsReturnedEvent, ORDER_CANCELLED, ORDER_ITEMS_RETURNED } from '../payments/application/events';
import { CatalogAdapter } from '../orders/infrastructure/CatalogAdapter';
import { createOrdersRouter } from '../orders/infrastructure/http/ordersRouter';
import { PgCartRepository, PgOrderRepository } from '../orders/infrastructure/pg/PgOrderRepositories';
import { CardProcessor, PayPalProcessor } from '../payments/application/methods/processors';
import { ListPayments, RefundPaymentManually } from '../payments/application/use-cases/paymentQueries';
import { RefundOrderPayment } from '../payments/application/use-cases/RefundOrderPayment';
import { PayOrder } from '../payments/application/use-cases/PayOrder';
import { createPaymentsRouter } from '../payments/infrastructure/http/paymentsRouter';
import { OrderAdapter } from '../payments/infrastructure/OrderAdapter';
import { PgPaymentRepository } from '../payments/infrastructure/pg/PgPaymentRepository';
import { StubPayPalGateway } from '../payments/infrastructure/StubPayPalGateway';
import { StubCardPaymentGateway } from '../payments/infrastructure/StubCardPaymentGateway';
import { InMemoryEventBus } from '../shared/infrastructure/InMemoryEventBus';
import { SystemClock, UuidGenerator } from '../shared/infrastructure/SystemAdapters';
import { authMiddleware, errorHandler } from '../shared/infrastructure/http/http';
import { Database } from '../shared/infrastructure/pg/Database';
import { UsersFacade } from '../users/application/public-api';
import { CreateStaffUser } from '../users/application/use-cases/CreateStaffUser';
import { LoginUser } from '../users/application/use-cases/LoginUser';
import { RegisterUser } from '../users/application/use-cases/RegisterUser';
import { HmacTokenService, ScryptPasswordHasher } from '../users/infrastructure/crypto';
import { createUsersRouter } from '../users/infrastructure/http/usersRouter';
import { PgUserRepository } from '../users/infrastructure/pg/PgUserRepository';

export interface Config { databaseUrl: string; jwtSecret: string; }

/** Composition root: единственное место, где контексты и адаптеры связываются. */
export function compose(config: Config): { app: Express; db: Database; registerUser: RegisterUser } {
  const db = new Database(new Pool({ connectionString: config.databaseUrl }));
  const ids = new UuidGenerator();
  const clock = new SystemClock();
  const bus = new InMemoryEventBus();

  // users
  const tokens = new HmacTokenService(config.jwtSecret);
  const users = new PgUserRepository(db);
  const hasher = new ScryptPasswordHasher();
  const registerUser = new RegisterUser(users, hasher, ids, clock);
  const login = new LoginUser(users, hasher, tokens);
  const usersApi = new UsersFacade(tokens, users);
  const auth = authMiddleware(usersApi);

  // catalog
  const products = new PgProductRepository(db);
  const catalogApi = new CatalogFacade(products, new ReserveStock(products), new ReleaseStock(products));

  // orders
  const orderRepo = new PgOrderRepository(db);
  const carts = new PgCartRepository(db);
  const catalogPort = new CatalogAdapter(catalogApi);
  const markPaid = new MarkOrderPaid(orderRepo, db, clock);
  bus.subscribe<PaymentSucceededEvent>(PAYMENT_SUCCEEDED, e => markPaid.execute(e.orderId));
  const ordersApi = new OrdersFacade(orderRepo);
  const notifier = new StubCustomerNotifier(usersApi);
  const notifyRefund = new NotifyRefund(orderRepo, notifier);
  bus.subscribe<PaymentRefundedEvent>(PAYMENT_REFUNDED, e => notifyRefund.execute(e.orderId, e.amountKopecks, e.currency, e.reason));

  // payments
  const paymentRepo = new PgPaymentRepository(db);
  const processors = [new CardProcessor(new StubCardPaymentGateway()), new PayPalProcessor(new StubPayPalGateway())];
  const pay = new PayOrder(paymentRepo, processors, new OrderAdapter(ordersApi), bus, ids, clock, db);
  const refund = new RefundOrderPayment(paymentRepo, processors, bus, ids, clock, db);
  bus.subscribe<OrderItemsReturnedEvent>(ORDER_ITEMS_RETURNED, e => refund.execute(e.orderId, e.reason, e.amountKopecks));
  bus.subscribe<OrderCancelledEvent>(ORDER_CANCELLED, e => refund.execute(e.orderId, e.reason));

  const app = express();
  app.use(express.json());
  app.get('/health', (_req, res) => { res.json({ status: 'ok' }); });
  app.use('/auth', createUsersRouter({ register: registerUser, login, createStaff: new CreateStaffUser(registerUser) }, auth));
  app.use('/products', createCatalogRouter({
    create: new CreateProduct(products, ids, clock), update: new UpdateProduct(products),
    list: new ListProducts(products), get: new GetProduct(products),
  }, auth));
  app.use(createOrdersRouter({
    getCart: new GetCart(carts, catalogPort), addToCart: new AddToCart(carts, catalogPort),
    removeFromCart: new RemoveFromCart(carts, catalogPort),
    checkout: new Checkout(carts, orderRepo, catalogPort, db, ids, clock),
    cancel: new CancelOrder(orderRepo, catalogPort, db, clock, bus, notifier),
    deliver: new MarkOrderDelivered(orderRepo, db, clock, notifier),
    startAssembly: new StartOrderAssembly(orderRepo, db, clock),
    returnItems: new ReturnOrderItems(orderRepo, catalogPort, db, clock, bus),
    list: new ListOrders(orderRepo), get: new GetOrder(orderRepo),
  }, auth));
  app.use(createPaymentsRouter({ pay, list: new ListPayments(paymentRepo), refund: new RefundPaymentManually(refund) }, auth));
  app.use(errorHandler);

  return { app, db, registerUser };
}
