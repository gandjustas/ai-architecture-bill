import { Database } from './infrastructure/db';
import {
  CreateProduct,
  GetProductsByIds,
  ListProducts,
  ReleaseStock,
  ReserveStock,
} from './contexts/catalog/application/usecases';
import { PgProductRepository } from './contexts/catalog/infrastructure/pgProductRepository';
import {
  AddToCart,
  CancelOrder,
  Checkout,
  FindOrderById,
  GetCart,
  GetOrder,
  ListOrders,
  MarkOrderPaid,
  RemoveCartItem,
  UpdateCartItem,
} from './contexts/orders/application/usecases';
import { CatalogAdapter } from './contexts/orders/infrastructure/catalogAdapter';
import { PgCartRepository } from './contexts/orders/infrastructure/pgCartRepository';
import { PgOrderRepository } from './contexts/orders/infrastructure/pgOrderRepository';
import { PayOrder } from './contexts/payments/application/payOrder';
import { OrdersAdapter } from './contexts/payments/infrastructure/ordersAdapter';
import { PgPaymentRepository } from './contexts/payments/infrastructure/pgPaymentRepository';
import { StubCardGateway } from './contexts/payments/infrastructure/stubCardGateway';
import { StubPaypalGateway } from './contexts/payments/infrastructure/stubPaypalGateway';
import { Authenticate, LoginUser, RegisterUser } from './contexts/users/application/usecases';
import { HmacTokenService } from './contexts/users/infrastructure/hmacTokenService';
import { PgUserRepository } from './contexts/users/infrastructure/pgUserRepository';
import { ScryptPasswordHasher } from './contexts/users/infrastructure/scryptPasswordHasher';

export interface Services {
  users: {
    register: RegisterUser;
    login: LoginUser;
    authenticate: Authenticate;
  };
  catalog: {
    listProducts: ListProducts;
    createProduct: CreateProduct;
  };
  orders: {
    addToCart: AddToCart;
    updateCartItem: UpdateCartItem;
    removeCartItem: RemoveCartItem;
    getCart: GetCart;
    checkout: Checkout;
    cancelOrder: CancelOrder;
    listOrders: ListOrders;
    getOrder: GetOrder;
  };
  payments: {
    payOrder: PayOrder;
  };
}

export function createServices(db: Database, tokenSecret: string): Services {
  const userRepository = new PgUserRepository(db);
  const productRepository = new PgProductRepository(db);
  const cartRepository = new PgCartRepository(db);
  const orderRepository = new PgOrderRepository(db);
  const paymentRepository = new PgPaymentRepository(db);

  const hasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService(tokenSecret);

  const getProductsByIds = new GetProductsByIds(productRepository);
  const reserveStock = new ReserveStock(productRepository);
  const releaseStock = new ReleaseStock(productRepository);
  const catalogPort = new CatalogAdapter(getProductsByIds, reserveStock, releaseStock);

  const findOrderById = new FindOrderById(orderRepository);
  const markOrderPaid = new MarkOrderPaid(orderRepository);
  const ordersPort = new OrdersAdapter(findOrderById, markOrderPaid);

  return {
    users: {
      register: new RegisterUser(userRepository, hasher, tokens),
      login: new LoginUser(userRepository, hasher, tokens),
      authenticate: new Authenticate(tokens),
    },
    catalog: {
      listProducts: new ListProducts(productRepository),
      createProduct: new CreateProduct(productRepository),
    },
    orders: {
      addToCart: new AddToCart(cartRepository, catalogPort),
      updateCartItem: new UpdateCartItem(cartRepository),
      removeCartItem: new RemoveCartItem(cartRepository),
      getCart: new GetCart(cartRepository, catalogPort),
      checkout: new Checkout(cartRepository, catalogPort, orderRepository, db),
      cancelOrder: new CancelOrder(orderRepository, catalogPort, db),
      listOrders: new ListOrders(orderRepository),
      getOrder: new GetOrder(orderRepository),
    },
    payments: {
      payOrder: new PayOrder(
        ordersPort,
        new StubCardGateway(),
        new StubPaypalGateway(),
        paymentRepository,
        db,
      ),
    },
  };
}
