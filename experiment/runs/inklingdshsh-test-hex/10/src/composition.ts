import type { Pool } from 'pg';
import { createPool, initSchema, PgTransactionManager } from './infrastructure/persistence/database.js';
import { PgUsersRepository } from './infrastructure/persistence/pgUsersRepository.js';
import { PgProductsRepository } from './infrastructure/persistence/pgProductsRepository.js';
import { PgCartsRepository } from './infrastructure/persistence/pgCartRepository.js';
import { PgOrdersRepository } from './infrastructure/persistence/pgOrderRepository.js';
import { PgPaymentsRepository } from './infrastructure/persistence/pgPaymentsRepository.js';
import { PgRefundsRepository } from './infrastructure/persistence/pgRefundsRepository.js';
import { OrdersServiceAdapter } from './infrastructure/persistence/ordersServiceAdapter.js';
import { ScryptPasswordHasher } from './infrastructure/auth/scryptPasswordHasher.js';
import { HmacTokenService } from './infrastructure/auth/hmacTokenService.js';
import { StubPaymentGateway } from './infrastructure/payments/stubPaymentGateway.js';
import { StubPayPalGateway } from './infrastructure/payments/stubPayPalGateway.js';
import { StubNotificationService } from './infrastructure/notifications/stubNotificationService.js';
import { RegisterUser } from './contexts/users/application/registerUser.js';
import { LoginUser } from './contexts/users/application/loginUser.js';
import { ListProducts } from './contexts/catalog/application/listProducts.js';
import { CreateProduct } from './contexts/catalog/application/createProduct.js';
import { UpdateProduct } from './contexts/catalog/application/updateProduct.js';
import { GetCart, AddCartItem, RemoveCartItem } from './contexts/orders/application/manageCart.js';
import { PlaceOrder } from './contexts/orders/application/placeOrder.js';
import { ListOrders, GetOrder } from './contexts/orders/application/listOrders.js';
import { CancelOrder } from './contexts/orders/application/cancelOrder.js';
import { RefundOrderItems } from './contexts/orders/application/refundOrderItems.js';
import { DeliverOrder } from './contexts/orders/application/deliverOrder.js';
import { StartAssembly } from './contexts/orders/application/startAssembly.js';
import { PayOrder } from './contexts/payments/application/payOrder.js';
import { GetOrderPayments } from './contexts/payments/application/getOrderPayments.js';
import { RefundOrder } from './contexts/payments/application/refundOrder.js';
import type { AppConfig } from './config.js';

export interface Deps {
  pool: Pool;
  transactionManager: PgTransactionManager;
  tokens: HmacTokenService;
  users: PgUsersRepository;
  registerUser: RegisterUser;
  loginUser: LoginUser;
  listProducts: ListProducts;
  createProduct: CreateProduct;
  updateProduct: UpdateProduct;
  getCart: GetCart;
  addCartItem: AddCartItem;
  removeCartItem: RemoveCartItem;
  placeOrder: PlaceOrder;
  listOrders: ListOrders;
  getOrder: GetOrder;
  cancelOrder: CancelOrder;
  refundOrderItems: RefundOrderItems;
  deliverOrder: DeliverOrder;
  startAssembly: StartAssembly;
  payOrder: PayOrder;
  getOrderPayments: GetOrderPayments;
  notifications: StubNotificationService;
}

export async function createDeps(config: AppConfig): Promise<Deps> {
  const pool = createPool(config.databaseUrl);
  await initSchema(pool);

  const users = new PgUsersRepository(pool);
  const products = new PgProductsRepository(pool);
  const carts = new PgCartsRepository(pool);
  const orders = new PgOrdersRepository(pool);
  const payments = new PgPaymentsRepository(pool);
  const refunds = new PgRefundsRepository(pool);
  const transactionManager = new PgTransactionManager(pool);

  const passwordHasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService(config.authSecret);
  const gateway = new StubPaymentGateway();
  const payPalGateway = new StubPayPalGateway();
  const notifications = new StubNotificationService();
  const ordersFacade = new OrdersServiceAdapter(orders);

  const refundOrder = new RefundOrder({ payments, refunds, cardGateway: gateway, payPalGateway });

  return {
    pool,
    transactionManager,
    tokens,
    users,
    registerUser: new RegisterUser({ users, passwordHasher }),
    loginUser: new LoginUser({ users, passwordHasher, tokens }),
    listProducts: new ListProducts({ products }),
    createProduct: new CreateProduct({ products }),
    updateProduct: new UpdateProduct({ products }),
    getCart: new GetCart({ carts, stock: products }),
    addCartItem: new AddCartItem({ carts, stock: products }),
    removeCartItem: new RemoveCartItem({ carts, stock: products }),
    placeOrder: new PlaceOrder({ carts, orders, stock: products, products, transactionManager }),
    listOrders: new ListOrders({ orders }),
    getOrder: new GetOrder({ orders }),
    cancelOrder: new CancelOrder({ orders, stock: products, refunds: refundOrder, notifications, transactionManager }),
    refundOrderItems: new RefundOrderItems({ orders, stock: products, refunds: refundOrder, transactionManager }),
    deliverOrder: new DeliverOrder({ orders }),
    startAssembly: new StartAssembly({ orders }),
    payOrder: new PayOrder({ payments, cardGateway: gateway, payPalGateway, orders: ordersFacade, transactionManager }),
    getOrderPayments: new GetOrderPayments({ payments, orders: ordersFacade }),
    notifications,
  };
}
