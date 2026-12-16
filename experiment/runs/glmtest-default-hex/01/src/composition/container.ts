import { ConflictError } from '../shared/errors';
import { Database } from '../shared/infrastructure/database';
import { SCHEMA_SQL } from '../shared/infrastructure/schema-sql';
import { Authenticate } from '../contexts/users/application/authenticate';
import { LoginUser } from '../contexts/users/application/login-user';
import { RegisterUser } from '../contexts/users/application/register-user';
import { PasswordHasher, TokenService, UserRepository } from '../contexts/users/domain/ports';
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
import { MarkOrderPaid } from '../contexts/orders/application/mark-order-paid';
import { RemoveFromCart } from '../contexts/orders/application/remove-from-cart';
import { CartRepository, OrderRepository } from '../contexts/orders/domain/ports';
import { PgCartRepository } from '../contexts/orders/infrastructure/pg-cart-repository';
import { PgOrderRepository } from '../contexts/orders/infrastructure/pg-order-repository';
import { GetOrderPayment } from '../contexts/payments/application/get-order-payment';
import { PayOrder } from '../contexts/payments/application/pay-order';
import {
  CardPaymentGateway,
  OrderPaymentPort,
  PaymentRepository,
  PaypalGateway,
} from '../contexts/payments/domain/ports';
import { PgPaymentRepository } from '../contexts/payments/infrastructure/pg-payment-repository';
import { StubCardPaymentGateway } from '../contexts/payments/infrastructure/stub-card-gateway';
import { StubPaypalGateway } from '../contexts/payments/infrastructure/stub-paypal-gateway';
import { createApp } from '../http/app';
import { HttpDeps } from '../http/deps';
import { CatalogGatewayAdapter, OrdersPaymentAdapter } from './adapters';

export interface AppConfig {
  databaseUrl: string;
  schema?: string;
  adminEmail?: string;
  adminPassword?: string;
  tokenSecret?: string;
  tokenTtlSeconds?: number;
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

  // orders context (catalog reached through the CatalogGateway port)
  const carts: CartRepository = new PgCartRepository(db);
  const orders: OrderRepository = new PgOrderRepository(db);
  const catalogGateway = new CatalogGatewayAdapter(inventory);
  const addToCart = new AddItemToCart(carts, catalogGateway);
  const getCart = new GetCart(carts, catalogGateway);
  const removeFromCart = new RemoveFromCart(carts);
  const checkout = new CheckoutCart(carts, catalogGateway, orders);
  const listOrders = new ListOrders(orders);
  const getOrder = new GetOrder(orders);
  const cancelOrder = new CancelOrder(orders, catalogGateway);

  // payments context (orders reached through the OrderPaymentPort port)
  const cardGateway: CardPaymentGateway = new StubCardPaymentGateway();
  const paypalGateway: PaypalGateway = new StubPaypalGateway();
  const paymentRepo: PaymentRepository = new PgPaymentRepository(db);
  const orderPaymentPort = new OrdersPaymentAdapter(orders);
  const payOrder = new PayOrder(paymentRepo, cardGateway, paypalGateway, orderPaymentPort);
  const getOrderPayment = new GetOrderPayment(paymentRepo, orderPaymentPort);

  await ensureAdminUser(registerUser, config.adminEmail ?? 'admin@shop.local', config.adminPassword ?? 'admin-admin-12345');

  const deps: HttpDeps = {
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
    payOrder,
    getOrderPayment,
  };

  return { app: createApp(deps), db, close: () => db.close() };
}

async function ensureAdminUser(
  registerUser: RegisterUser,
  email: string,
  password: string,
): Promise<void> {
  try {
    await registerUser.execute({ email, password, role: 'admin' }, { allowAdminRole: true });
  } catch (error) {
    if (!(error instanceof ConflictError)) {
      throw error;
    }
    // Admin already exists from a previous run - nothing to do.
  }
}
