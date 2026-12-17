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
  PayOrderUseCase,
  RemoveFromCartUseCase,
} from '../domain/orders/usecases';
import { ChargeCardUseCase } from '../domain/payments/usecases';
import { PaymentService } from '../domain/orders/ports';

export interface Container {
  pool: Pool;
  schema: PostgresSchema;
  tokenService: TokenService;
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
    listOrders: ListOrdersUseCase;
    getOrder: GetOrderUseCase;
  };
  payments: {
    chargeCard: ChargeCardUseCase;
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
  const catalogGateway = new PgCatalogGateway(pool);
  const hasher = new BcryptPasswordHasher();
  const tokens = new JwtTokenService(jwtSecret);
  const paymentGateway = new StubPaymentGateway();

  // Use cases (domain).
  const register = new RegisterUserUseCase(userRepo, hasher);
  const login = new LoginUserUseCase(userRepo, hasher, tokens);

  const createProduct = new CreateProductUseCase(productRepo);
  const listProducts = new ListProductsUseCase(productRepo);
  const updateProduct = new UpdateProductUseCase(productRepo);

  const chargeCard = new ChargeCardUseCase(paymentGateway, paymentRepo);

  /**
   * Bridge implementing the orders -> payments port on top of the
   * payments context use case. Contexts communicate only through this
   * explicitly declared interface.
   */
  const paymentService: PaymentService = {
    async pay(input) {
      const payment = await chargeCard.execute(input);
      return { approved: payment.status === 'approved', paymentId: payment.id };
    },
  };

  return {
    pool,
    schema: new PostgresSchema(pool),
    tokenService: tokens,
    users: { register, login },
    catalog: { createProduct, listProducts, updateProduct },
    orders: {
      getCart: new GetCartUseCase(cartRepo),
      addToCart: new AddToCartUseCase(cartRepo, catalogGateway),
      removeFromCart: new RemoveFromCartUseCase(cartRepo),
      clearCart: new ClearCartUseCase(cartRepo),
      checkout: new CheckoutUseCase(cartRepo, orderRepo, catalogGateway),
      payOrder: new PayOrderUseCase(orderRepo, paymentService),
      cancelOrder: new CancelOrderUseCase(orderRepo, catalogGateway),
      listOrders: new ListOrdersUseCase(orderRepo),
      getOrder: new GetOrderUseCase(orderRepo),
    },
    payments: { chargeCard },
  };
}