import { ConflictError } from '../shared/errors';
import { Database } from '../shared/infrastructure/database';
import { SCHEMA_SQL } from '../shared/infrastructure/schema-sql';
import { Authenticate } from '../contexts/users/application/authenticate';
import { LoginUser } from '../contexts/users/application/login-user';
import { RegisterUser } from '../contexts/users/application/register-user';
import { AccessPolicy } from '../contexts/users/domain/access-policy';
import { PasswordHasher, TokenService, UserRepository } from '../contexts/users/domain/ports';
import { UserRole } from '../contexts/users/domain/user';
import { HmacTokenService } from '../contexts/users/infrastructure/hmac-token-service';
import { PgUserRepository } from '../contexts/users/infrastructure/pg-user-repository';
import { ScryptPasswordHasher } from '../contexts/users/infrastructure/scrypt-password-hasher';
import { CreateProduct } from '../contexts/catalog/application/create-product';
import { GetProduct } from '../contexts/catalog/application/get-product';
import { InventoryService } from '../contexts/catalog/application/inventory-service';
import { ListProducts } from '../contexts/catalog/application/list-products';
import { UpdateProduct } from '../contexts/catalog/application/update-product';
import { ProductRepository } from '../contexts/catalog/domain/ports';
import { PgProductRepository } from '../contexts/catalog/infrastructure/pg-product-repository';
import { AddItemToCart } from '../contexts/orders/application/add-item-to-cart';
import { CancelOrder } from '../contexts/orders/application/cancel-order';
import { CheckoutCart } from '../contexts/orders/application/checkout-cart';
import { GetCart } from '../contexts/orders/application/get-cart';
import { GetOrder } from '../contexts/orders/application/get-order';
import { ListOrders } from '../contexts/orders/application/list-orders';
import { MarkOrderDelivered } from '../contexts/orders/application/mark-order-delivered';
import { StartOrderAssembly } from '../contexts/orders/application/start-order-assembly';
import { MarkOrderPaid } from '../contexts/orders/application/mark-order-paid';
import { RemoveFromCart } from '../contexts/orders/application/remove-from-cart';
import {
  CartRepository,
  OrderEventNotifier,
  OrderRepository,
} from '../contexts/orders/domain/ports';
import { ConsoleOrderNotifier } from '../contexts/orders/infrastructure/console-notifier';
import { PgCartRepository } from '../contexts/orders/infrastructure/pg-cart-repository';
import { PgOrderRepository } from '../contexts/orders/infrastructure/pg-order-repository';
import { GetOrderPayment } from '../contexts/payments/application/get-order-payment';
import { GetOrderRefund } from '../contexts/payments/application/get-order-refund';
import { PayOrder } from '../contexts/payments/application/pay-order';
import { RefundOrderPayment } from '../contexts/payments/application/refund-order-payment';
import { RefundOrderItems } from '../contexts/payments/application/refund-order-items';
import {
  CardPaymentGateway,
  OrderPaymentPort,
  PaymentRepository,
  PaypalGateway,
  RefundRepository,
} from '../contexts/payments/domain/ports';
import { PgPaymentRepository } from '../contexts/payments/infrastructure/pg-payment-repository';
import { PgRefundRepository } from '../contexts/payments/infrastructure/pg-refund-repository';
import { StubCardPaymentGateway } from '../contexts/payments/infrastructure/stub-card-gateway';
import { StubPaypalGateway } from '../contexts/payments/infrastructure/stub-paypal-gateway';
import { createApp } from '../http/app';
import { HttpDeps } from '../http/deps';
import { CatalogGatewayAdapter, OrdersPaymentAdapter, PaymentsRefundAdapter } from './adapters';

export interface AppConfig {
  databaseUrl: string;
  schema?: string;
  adminEmail?: string;
  adminPassword?: string;
  adminRegion?: string;
  managerEmail?: string;
  managerPassword?: string;
  managerRegion?: string;
  supportEmail?: string;
  supportPassword?: string;
  supportRegion?: string;
  tokenSecret?: string;
  tokenTtlSeconds?: number;
  /** Override for tests: spy on customer notifications. Defaults to a console stub. */
  notifier?: OrderEventNotifier;
}

export interface RunningApp {
  app: ReturnType<typeof createApp>;
  db: Database;
  close(): Promise<void>;
}

/**
 * Composition root: creates all adapters, wires ports to their
 * implementations, applies the schema and assembles the HTTP application.
 */
export async function bootstrap(config: AppConfig): Promise<RunningApp> {
  const db = new Database(config.databaseUrl, config.schema ?? 'public');
  await db.ensureSchema(SCHEMA_SQL);

  // users context
  const users: UserRepository = new PgUserRepository(db);
  const hasher: PasswordHasher = new ScryptPasswordHasher();
  const tokens: TokenService = new HmacTokenService(config.tokenSecret ?? 'dev-secret-change-me');
  const accessPolicy = new AccessPolicy();
  const registerUser = new RegisterUser(users, hasher);
  const loginUser = new LoginUser(users, hasher, tokens, config.tokenTtlSeconds ?? 24 * 60 * 60);
  const authenticate = new Authenticate(users, tokens);

  // catalog context
  const products: ProductRepository = new PgProductRepository(db);
  const inventory = new InventoryService(products);
  const createProduct = new CreateProduct(products);
  const updateProduct = new UpdateProduct(products);
  const getProduct = new GetProduct(products);
  const listProducts = new ListProducts(products);

  // orders context: persistence (catalog and refunds are reached only
  // through declared ports further below)
  const carts: CartRepository = new PgCartRepository(db);
  const orders: OrderRepository = new PgOrderRepository(db);
  const catalogGateway = new CatalogGatewayAdapter(inventory);

  // payments context (orders reached through the OrderPaymentPort port)
  const cardGateway: CardPaymentGateway = new StubCardPaymentGateway();
  const paypalGateway: PaypalGateway = new StubPaypalGateway();
  const paymentRepo: PaymentRepository = new PgPaymentRepository(db);
  const refunds: RefundRepository = new PgRefundRepository(db);
  const markOrderPaid = new MarkOrderPaid(orders);
  const orderPaymentPort = new OrdersPaymentAdapter(orders, markOrderPaid, catalogGateway);
  const payOrder = new PayOrder(paymentRepo, cardGateway, paypalGateway, orderPaymentPort, accessPolicy);
  const getOrderPayment = new GetOrderPayment(paymentRepo, orderPaymentPort, accessPolicy);
  const refundOrderPayment = new RefundOrderPayment(paymentRepo, refunds, cardGateway, paypalGateway);
  const orderRefundPort = new PaymentsRefundAdapter(refundOrderPayment);
  const getOrderRefund = new GetOrderRefund(refunds, orderPaymentPort, accessPolicy);
  const refundOrderItems = new RefundOrderItems(
    paymentRepo,
    refunds,
    cardGateway,
    paypalGateway,
    orderPaymentPort,
    accessPolicy,
  );

  // orders context use cases (catalog and refunds reached through declared ports)
  const notifier: OrderEventNotifier = config.notifier ?? new ConsoleOrderNotifier();
  const addToCart = new AddItemToCart(carts, catalogGateway);
  const getCart = new GetCart(carts, catalogGateway);
  const removeFromCart = new RemoveFromCart(carts);
  const checkout = new CheckoutCart(carts, catalogGateway, orders);
  const listOrders = new ListOrders(orders, accessPolicy);
  const getOrder = new GetOrder(orders, accessPolicy);
  const cancelOrder = new CancelOrder(orders, catalogGateway, orderRefundPort, notifier, accessPolicy);
  const markOrderDelivered = new MarkOrderDelivered(orders, accessPolicy);
  const startOrderAssembly = new StartOrderAssembly(orders, accessPolicy);

  await ensureSeedUser(registerUser, config.adminEmail ?? 'admin@shop.local', config.adminPassword ?? 'admin-admin-12345', 'admin', config.adminRegion ?? 'msk');
  await ensureSeedUser(registerUser, config.managerEmail ?? 'manager@shop.local', config.managerPassword ?? 'manager-manager-12345', 'manager', config.managerRegion ?? 'msk');
  await ensureSeedUser(registerUser, config.supportEmail ?? 'support@shop.local', config.supportPassword ?? 'support-support-12345', 'support', config.supportRegion ?? 'msk');

  const deps: HttpDeps = {
    accessPolicy,
    authenticate,
    registerUser,
    loginUser,
    createProduct,
    getProduct,
    listProducts,
    updateProduct,
    addToCart,
    getCart,
    removeFromCart,
    checkout,
    listOrders,
    getOrder,
    cancelOrder,
    markOrderDelivered,
    startOrderAssembly,
    payOrder,
    getOrderPayment,
    getOrderRefund,
    refundOrderItems,
  };

  return { app: createApp(deps), db, close: () => db.close() };
}

async function ensureSeedUser(
  registerUser: RegisterUser,
  email: string,
  password: string,
  role: UserRole,
  region: string,
): Promise<void> {
  try {
    await registerUser.execute({ email, password, role, region }, { allowPrivileged: true });
  } catch (error) {
    if (!(error instanceof ConflictError)) {
      throw error;
    }
    // The account already exists from a previous run - nothing to do.
  }
}
