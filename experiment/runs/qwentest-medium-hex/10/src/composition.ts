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
  DeliverOrder,
  FindOrderById,
  FindOrderByIdForUpdate,
  GetCart,
  GetOrder,
  ListOrders,
  MarkOrderPaid,
  RefundOrderItems,
  RemoveCartItem,
  StartAssembly,
  UpdateCartItem,
} from './contexts/orders/application/usecases';
import { OrderNotifier } from './contexts/orders/application/ports';
import { CatalogAdapter } from './contexts/orders/infrastructure/catalogAdapter';
import { PaymentsAdapter } from './contexts/orders/infrastructure/paymentsAdapter';
import { PgCartRepository } from './contexts/orders/infrastructure/pgCartRepository';
import { PgOrderRepository } from './contexts/orders/infrastructure/pgOrderRepository';
import { StubOrderNotifier } from './contexts/orders/infrastructure/stubOrderNotifier';
import { ListOrderPayments } from './contexts/payments/application/listOrderPayments';
import { PayOrder } from './contexts/payments/application/payOrder';
import { CardPaymentGateway, PaypalGateway } from './contexts/payments/application/ports';
import { RefundOrderAmount } from './contexts/payments/application/refundOrderAmount';
import { RefundOrderPayment } from './contexts/payments/application/refundOrderPayment';
import { OrdersAdapter } from './contexts/payments/infrastructure/ordersAdapter';
import { PgPaymentRepository } from './contexts/payments/infrastructure/pgPaymentRepository';
import { PgRefundRepository } from './contexts/payments/infrastructure/pgRefundRepository';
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
    deliverOrder: DeliverOrder;
    startAssembly: StartAssembly;
    refundOrderItems: RefundOrderItems;
    listOrders: ListOrders;
    getOrder: GetOrder;
  };
  payments: {
    payOrder: PayOrder;
    listOrderPayments: ListOrderPayments;
  };
}

export interface ServiceOptions {
  notifier?: OrderNotifier;
  cardGateway?: CardPaymentGateway;
  paypalGateway?: PaypalGateway;
}

export function createServices(db: Database, tokenSecret: string, options: ServiceOptions = {}): Services {
  const userRepository = new PgUserRepository(db);
  const productRepository = new PgProductRepository(db);
  const cartRepository = new PgCartRepository(db);
  const orderRepository = new PgOrderRepository(db);
  const paymentRepository = new PgPaymentRepository(db);
  const refundRepository = new PgRefundRepository(db);

  const hasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService(tokenSecret);
  const cardGateway = options.cardGateway ?? new StubCardGateway();
  const paypalGateway = options.paypalGateway ?? new StubPaypalGateway();
  const notifier = options.notifier ?? new StubOrderNotifier();

  const getProductsByIds = new GetProductsByIds(productRepository);
  const reserveStock = new ReserveStock(productRepository);
  const releaseStock = new ReleaseStock(productRepository);
  const catalogPort = new CatalogAdapter(getProductsByIds, reserveStock, releaseStock);

  const findOrderById = new FindOrderById(orderRepository);
  const findOrderByIdForUpdate = new FindOrderByIdForUpdate(orderRepository);
  const markOrderPaid = new MarkOrderPaid(orderRepository);
  const ordersPort = new OrdersAdapter(findOrderById, findOrderByIdForUpdate, markOrderPaid);

  const refundOrderAmount = new RefundOrderAmount(
    paymentRepository,
    refundRepository,
    cardGateway,
    paypalGateway,
    db,
  );
  const refundOrderPayment = new RefundOrderPayment(
    paymentRepository,
    refundRepository,
    refundOrderAmount,
    db,
  );
  const refundPort = new PaymentsAdapter(refundOrderPayment, refundOrderAmount);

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
      cancelOrder: new CancelOrder(orderRepository, catalogPort, refundPort, notifier, db),
      deliverOrder: new DeliverOrder(orderRepository),
      startAssembly: new StartAssembly(orderRepository),
      refundOrderItems: new RefundOrderItems(orderRepository, catalogPort, refundPort, db),
      listOrders: new ListOrders(orderRepository),
      getOrder: new GetOrder(orderRepository),
    },
    payments: {
      payOrder: new PayOrder(ordersPort, cardGateway, paypalGateway, paymentRepository, db),
      listOrderPayments: new ListOrderPayments(ordersPort, paymentRepository),
    },
  };
}
