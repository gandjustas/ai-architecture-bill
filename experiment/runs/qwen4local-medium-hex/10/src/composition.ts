import 'dotenv/config';
import { getPool } from './infrastructure/db/pool';

import { PgUserRepository } from './infrastructure/postgres/user-repository';
import { PgProductRepository } from './infrastructure/postgres/product-repository';
import { PgOrderRepository } from './infrastructure/postgres/order-repository';
import { PgCartRepository } from './infrastructure/postgres/cart-repository';
import { PgPaymentRepository } from './infrastructure/postgres/payment-repository';

import { ScryptPasswordHasher } from './infrastructure/auth/scrypt-password-hasher';
import { HmacTokenService } from './infrastructure/auth/hmac-token-service';
import { StubPaymentGateway } from './infrastructure/payments/stub-payment-gateway';
import { StubPayPalGateway } from './infrastructure/payments/stub-paypal-gateway';
import { CatalogGatewayAdapter } from './infrastructure/adapters/catalog-gateway-adapter';
import { PaymentClientAdapter } from './infrastructure/adapters/payment-client-adapter';
import { StubNotificationSender } from './infrastructure/notifications/stub-notification-sender';

import { InMemoryEventBus } from './shared/event-bus';

import { RegisterUser } from './contexts/users/application/use-cases/register-user';
import { LoginUser } from './contexts/users/application/use-cases/login-user';
import { GetProfile } from './contexts/users/application/use-cases/get-profile';

import { ListProducts } from './contexts/catalog/application/use-cases/list-products';
import { GetProduct } from './contexts/catalog/application/use-cases/get-product';
import { CreateProduct } from './contexts/catalog/application/use-cases/create-product';
import { AdjustStock } from './contexts/catalog/application/use-cases/adjust-stock';

import { GetCart } from './contexts/orders/application/use-cases/get-cart';
import { AddToCart } from './contexts/orders/application/use-cases/add-to-cart';
import { RemoveFromCart } from './contexts/orders/application/use-cases/remove-from-cart';
import { Checkout } from './contexts/orders/application/use-cases/checkout';
import { PayOrder } from './contexts/orders/application/use-cases/pay-order';
import { CancelOrder } from './contexts/orders/application/use-cases/cancel-order';
import { MarkOrderDelivered } from './contexts/orders/application/use-cases/mark-order-delivered';
import { StartOrderAssembly } from './contexts/orders/application/use-cases/start-order-assembly';
import { RefundOrderItems } from './contexts/orders/application/use-cases/refund-order-items';
import { ListUserOrders, ListRegionOrders } from './contexts/orders/application/use-cases/list-orders';

import { ProcessPayment } from './contexts/payments/application/use-cases/process-payment';
import { RefundOrderPayments } from './contexts/payments/application/use-cases/refund-payment';
import { RefundAmount } from './contexts/payments/application/use-cases/refund-amount';
import { GetOrderPaidAmount } from './contexts/payments/application/use-cases/get-order-paid-amount';
import { ListPayments } from './contexts/payments/application/use-cases/list-payments';

import { createAuthController } from './infrastructure/express/controllers/auth-controller';
import { createCatalogController } from './infrastructure/express/controllers/catalog-controller';
import { createCartController } from './infrastructure/express/controllers/cart-controller';
import { createOrdersController } from './infrastructure/express/controllers/orders-controller';
import { createPaymentsController } from './infrastructure/express/controllers/payments-controller';

/**
 * Composition root: единственное место, где все зависимости связываются вместе.
 * Домен и use cases получают готовые порты; Express и PostgreSQL — только в инфраструктуре.
 */
export function buildAppDependencies() {
  const pool = getPool();

  // --- инфраструктурные адаптеры ---
  const users = new PgUserRepository(pool);
  const products = new PgProductRepository(pool);
  const ordersRepo = new PgOrderRepository(pool);
  const carts = new PgCartRepository(pool);
  const paymentsRepo = new PgPaymentRepository(pool);

  const hasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService(process.env.TOKEN_SECRET ?? '');
  const events = new InMemoryEventBus();
  // Два независимых провайдера оплаты со своими API (заглушки).
  const cardGateway = new StubPaymentGateway();
  const paypalGateway = new StubPayPalGateway();

  // Межконтекстные адаптеры: orders -> catalog и orders -> payments.
  const catalogGateway = new CatalogGatewayAdapter(products);
  const processPayment = new ProcessPayment({
    payments: paymentsRepo,
    cardGateway,
    paypalGateway,
  });
  const refundOrderPayments = new RefundOrderPayments({
    payments: paymentsRepo,
    cardGateway,
    paypalGateway,
  });
  const getOrderPaidAmount = new GetOrderPaidAmount(paymentsRepo);
  const refundAmount = new RefundAmount({
    payments: paymentsRepo,
    cardGateway,
    paypalGateway,
  });
  const paymentClient = new PaymentClientAdapter(
    processPayment,
    getOrderPaidAmount,
    refundOrderPayments,
    refundAmount
  );

  // Отправка уведомлений покупателю — заглушка.
  const notifier = new StubNotificationSender();

  // Логируем доменные события (пример подписчика).
  events.on((event) => {
    console.log('[event]', event.type, JSON.stringify(event.payload));
  });

  // --- use cases ---
  const registerUser = new RegisterUser({ users, hasher, tokens });
  const loginUser = new LoginUser({ users, hasher, tokens });
  const getProfile = new GetProfile(users);

  const listProducts = new ListProducts(products);
  const getProduct = new GetProduct(products);
  const createProduct = new CreateProduct(products);
  const adjustStock = new AdjustStock(products);

  const getCart = new GetCart(carts);
  const addToCart = new AddToCart(carts, catalogGateway);
  const removeFromCart = new RemoveFromCart(carts);
  const checkout = new Checkout({ orders: ordersRepo, carts, catalog: catalogGateway, events });
  const payOrder = new PayOrder({ orders: ordersRepo, paymentClient, events });
  const cancelOrder = new CancelOrder({
    orders: ordersRepo,
    catalog: catalogGateway,
    paymentClient,
    notifier,
    events,
  });
  const refundOrderItems = new RefundOrderItems({
    orders: ordersRepo,
    catalog: catalogGateway,
    paymentClient,
    events,
  });
  const markOrderDelivered = new MarkOrderDelivered({ orders: ordersRepo, events });
  const startOrderAssembly = new StartOrderAssembly({ orders: ordersRepo, events });
  const listUserOrders = new ListUserOrders(ordersRepo);
  const listRegionOrders = new ListRegionOrders(ordersRepo);

  // Платежи: только просмотр (use case ListPayments не даёт делать возвраты).
  const listPayments = new ListPayments(paymentsRepo);

  // --- контроллеры ---
  const authController = createAuthController({ registerUser, loginUser, getProfile });
  const catalogController = createCatalogController({
    listProducts,
    getProduct,
    createProduct,
    adjustStock,
  });
  const cartController = createCartController({ getCart, addToCart, removeFromCart });
  const ordersController = createOrdersController({
    checkout,
    payOrder,
    cancelOrder,
    refundOrderItems,
    markOrderDelivered,
    startOrderAssembly,
    listUserOrders,
    listRegionOrders,
  });
  const paymentsController = createPaymentsController({ listPayments });

  return { tokens, authController, catalogController, cartController, ordersController, paymentsController };
}
