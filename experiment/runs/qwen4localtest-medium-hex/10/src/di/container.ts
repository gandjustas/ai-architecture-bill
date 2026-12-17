import { Pool } from 'pg';

import { createPool } from '../adapters/outbound/postgres/pool';
import { PostgresSchema } from '../adapters/outbound/postgres/schema';
import { PgUserRepository } from '../adapters/outbound/postgres/user-repository.pg';
import { PgProductRepository } from '../adapters/outbound/postgres/product-repository.pg';
import { PgCartRepository } from '../adapters/outbound/postgres/cart-repository.pg';
import { PgOrderRepository } from '../adapters/outbound/postgres/order-repository.pg';
import { PgPaymentRepository } from '../adapters/outbound/postgres/payment-repository.pg';
import { PgCatalogGateway } from '../adapters/outbound/postgres/catalog-gateway.pg';
import { BcryptPasswordHasher } from '../adapters/outbound/security/bcrypt-hasher';
import { JwtTokenService } from '../adapters/outbound/security/jwt-token-service';
import { StubPaymentGateway } from '../adapters/outbound/payment/stub-gateway';
import { StubPayPalGateway } from '../adapters/outbound/payment/stub-paypal-gateway';
import { StubOrderNotifier } from '../adapters/outbound/notification/stub-order-notifier';
import { PgRefundRepository } from '../adapters/outbound/postgres/refund-repository.pg';
import { OrdersRegionGateway } from '../adapters/outbound/postgres/orders-region-gateway.pg';
import { TokenService } from '../domain/users/ports';

import { RegisterUserUseCase, LoginUserUseCase } from '../domain/users/usecases';
import { CreateProductUseCase, ListProductsUseCase, UpdateProductUseCase } from '../domain/catalog/usecases';
import {
  AddToCartUseCase,
  CancelOrderUseCase,
  CheckoutUseCase,
  ClearCartUseCase,
  GetCartUseCase,
  GetOrderUseCase,
  ListOrdersUseCase,
  MarkOrderDeliveredUseCase,
  PayOrderUseCase,
  RefundOrderItemsUseCase,
  RemoveFromCartUseCase,
  StartAssemblyUseCase,
} from '../domain/orders/usecases';
import {
  ChargeCardUseCase,
  GetPaidAmountUseCase,
  GetRefundedQuantitiesUseCase,
  ListPaymentsUseCase,
  PayWithPayPalUseCase,
  RefundAmountUseCase,
  RefundPaymentUseCase,
} from '../domain/payments/usecases';
import { PaymentService } from '../domain/orders/ports';

export interface Container {
  pool: Pool;
  schema: PostgresSchema;
  tokenService: TokenService;
  notifications: StubOrderNotifier;
  users: {
    register: RegisterUserUseCase;
    login: LoginUserUseCase;
  };
  catalog: {
    createProduct: CreateProductUseCase;
    listProducts: ListProductsUseCase;
    updateProduct: UpdateProductUseCase;
  };
  orders: {
    getCart: GetCartUseCase;
    addToCart: AddToCartUseCase;
    removeFromCart: RemoveFromCartUseCase;
    clearCart: ClearCartUseCase;
    checkout: CheckoutUseCase;
    payOrder: PayOrderUseCase;
    cancelOrder: CancelOrderUseCase;
    refundItems: RefundOrderItemsUseCase;
    startAssembly: StartAssemblyUseCase;
    markOrderDelivered: MarkOrderDeliveredUseCase;
    listOrders: ListOrdersUseCase;
    getOrder: GetOrderUseCase;
  };
  payments: {
    chargeCard: ChargeCardUseCase;
    payWithPayPal: PayWithPayPalUseCase;
    refundPayment: RefundPaymentUseCase;
    refundAmount: RefundAmountUseCase;
    getRefundedQuantities: GetRefundedQuantitiesUseCase;
    getPaidAmount: GetPaidAmountUseCase;
    listPayments: ListPaymentsUseCase;
  };
}

export interface ContainerOptions {
  pool?: Pool;
  jwtSecret?: string;
}

/**
 * Composition root: the only place where domain ports are wired to
 * infrastructure adapters. Domain code never sees any of these imports.
 */
export function createContainer(options: ContainerOptions = {}): Container {
  const pool = options.pool ?? createPool(process.env.DATABASE_URL ?? '');
  const jwtSecret = options.jwtSecret ?? process.env.JWT_SECRET ?? 'dev-secret-change-me';

  // Infrastructure adapters (outbound).
  const userRepo = new PgUserRepository(pool);
  const productRepo = new PgProductRepository(pool);
  const cartRepo = new PgCartRepository(pool);
  const orderRepo = new PgOrderRepository(pool);
  const paymentRepo = new PgPaymentRepository(pool);
  const refundRepo = new PgRefundRepository(pool);
  const catalogGateway = new PgCatalogGateway(pool);
  const hasher = new BcryptPasswordHasher();
  const tokens = new JwtTokenService(jwtSecret);
  const paymentGateway = new StubPaymentGateway();
  const payPalGateway = new StubPayPalGateway();
  const orderNotifier = new StubOrderNotifier();

  // Use cases (domain).
  const register = new RegisterUserUseCase(userRepo, hasher);
  const login = new LoginUserUseCase(userRepo, hasher, tokens);

  const createProduct = new CreateProductUseCase(productRepo);
  const listProducts = new ListProductsUseCase(productRepo);
  const updateProduct = new UpdateProductUseCase(productRepo);

  const chargeCard = new ChargeCardUseCase(paymentGateway, paymentRepo);
  const payWithPayPal = new PayWithPayPalUseCase(payPalGateway, paymentRepo);
  const refundPayment = new RefundPaymentUseCase(paymentGateway, payPalGateway, paymentRepo, refundRepo);
  const refundAmount = new RefundAmountUseCase(paymentGateway, payPalGateway, paymentRepo, refundRepo);
  const getRefundedQuantities = new GetRefundedQuantitiesUseCase(refundRepo);
  const getPaidAmount = new GetPaidAmountUseCase(paymentRepo);
  // Support staff see only payments of orders in their region: the orders
  // context provides delivery regions through the OrdersGateway port.
  const ordersRegionGateway = new OrdersRegionGateway(orderRepo);
  const listPayments = new ListPaymentsUseCase(paymentRepo, ordersRegionGateway);

  /**
   * Bridge implementing the orders -> payments port on top of the
   * payments context use cases. The buyer-selected method decides which
   * use case handles the payment; refunds are routed by the method of the
   * original payment. Contexts communicate only through this explicitly
   * declared interface.
   */
  const paymentService: PaymentService = {
    async pay(input) {
      const payment =
        input.method === 'paypal'
          ? await payWithPayPal.execute({
              orderId: input.orderId,
              amountCents: input.amountCents,
              currency: input.currency,
              payerEmail: input.payerEmail ?? '',
            })
          : await chargeCard.execute({
              orderId: input.orderId,
              amountCents: input.amountCents,
              currency: input.currency,
              cardNumber: input.cardNumber ?? '',
            });
      return { approved: payment.status === 'approved', paymentId: payment.id };
    },
    async refund(input) {
      const refunds = await refundPayment.execute({ orderId: input.orderId, reason: input.reason });
      return { refundedCount: refunds.length };
    },
    async refundAmount(input) {
      const refunds = await refundAmount.execute({
        orderId: input.orderId,
        amountCents: input.amountCents,
        reason: input.reason,
        items: input.items,
      });
      return { refundedCount: refunds.length };
    },
    async refundedQuantities(input) {
      return getRefundedQuantities.execute(input);
    },
    async paidAmount(input) {
      return getPaidAmount.execute(input);
    },
  };

  return {
    pool,
    schema: new PostgresSchema(pool),
    tokenService: tokens,
    notifications: orderNotifier,
    users: { register, login },
    catalog: { createProduct, listProducts, updateProduct },
    orders: {
      getCart: new GetCartUseCase(cartRepo),
      addToCart: new AddToCartUseCase(cartRepo, catalogGateway),
      removeFromCart: new RemoveFromCartUseCase(cartRepo),
      clearCart: new ClearCartUseCase(cartRepo),
      checkout: new CheckoutUseCase(cartRepo, orderRepo, catalogGateway),
      payOrder: new PayOrderUseCase(orderRepo, paymentService),
      cancelOrder: new CancelOrderUseCase(orderRepo, catalogGateway, paymentService, orderNotifier),
      refundItems: new RefundOrderItemsUseCase(orderRepo, catalogGateway, paymentService),
      startAssembly: new StartAssemblyUseCase(orderRepo),
      markOrderDelivered: new MarkOrderDeliveredUseCase(orderRepo),
      listOrders: new ListOrdersUseCase(orderRepo),
      getOrder: new GetOrderUseCase(orderRepo),
    },
    payments: { chargeCard, payWithPayPal, refundPayment, refundAmount, getRefundedQuantities, getPaidAmount, listPayments },
  };
}