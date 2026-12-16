import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool, initSchema, PgTransactionManager } from '../../src/infrastructure/persistence/database.js';
import { PgUsersRepository } from '../../src/infrastructure/persistence/pgUsersRepository.js';
import { PgProductsRepository } from '../../src/infrastructure/persistence/pgProductsRepository.js';
import { PgCartsRepository } from '../../src/infrastructure/persistence/pgCartRepository.js';
import { PgOrdersRepository } from '../../src/infrastructure/persistence/pgOrderRepository.js';
import { PgPaymentsRepository } from '../../src/infrastructure/persistence/pgPaymentsRepository.js';
import { OrdersServiceAdapter } from '../../src/infrastructure/persistence/ordersServiceAdapter.js';
import { ScryptPasswordHasher } from '../../src/infrastructure/auth/scryptPasswordHasher.js';
import { HmacTokenService } from '../../src/infrastructure/auth/hmacTokenService.js';
import { StubPaymentGateway } from '../../src/infrastructure/payments/stubPaymentGateway.js';
import { StubPayPalGateway } from '../../src/infrastructure/payments/stubPayPalGateway.js';
import { RegisterUser } from '../../src/contexts/users/application/registerUser.js';
import { LoginUser } from '../../src/contexts/users/application/loginUser.js';
import { CreateProduct } from '../../src/contexts/catalog/application/createProduct.js';
import { PlaceOrder } from '../../src/contexts/orders/application/placeOrder.js';
import { CancelOrder } from '../../src/contexts/orders/application/cancelOrder.js';
import { GetCart, AddCartItem } from '../../src/contexts/orders/application/manageCart.js';
import { PayOrder } from '../../src/contexts/payments/application/payOrder.js';
import type { Pool } from 'pg';

/**
 * Integration test against the real PostgreSQL instance. Tests use a dedicated
 * `ishsh_hex_test` database — the app database is never touched.
 * Skipped entirely when DATABASE_URL is not set.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const TEST_DB_NAME = 'ishsh_hex_test';

function testDatabaseUrl(appUrl: string): string {
  const url = new URL(appUrl);
  url.pathname = `/${TEST_DB_NAME}`;
  return url.toString();
}

describe.skipIf(!DATABASE_URL)('postgres integration', () => {
  let pool: Pool;
  let adminPool: Pool;
  let users: PgUsersRepository;
  let products: PgProductsRepository;
  let carts: PgCartsRepository;
  let orders: PgOrdersRepository;
  let payments: PgPaymentsRepository;
  let transactionManager: PgTransactionManager;
  let hasher: ScryptPasswordHasher;
  let tokens: HmacTokenService;
  let gateway: StubPaymentGateway;
  let payPalGateway: StubPayPalGateway;

  let registerUser: RegisterUser;
  let loginUser: LoginUser;
  let createProduct: CreateProduct;
  let getCart: GetCart;
  let addCartItem: AddCartItem;
  let placeOrder: PlaceOrder;
  let cancelOrder: CancelOrder;
  let payOrder: PayOrder;

  beforeAll(async () => {
    // Create the dedicated test database if it does not exist yet.
    adminPool = createPool(DATABASE_URL!);
    const client = await adminPool.connect();
    try {
      await client.query(`CREATE DATABASE ${TEST_DB_NAME}`);
    } catch {
      // Database already exists — nothing to do.
    } finally {
      client.release();
    }

    pool = createPool(testDatabaseUrl(DATABASE_URL!));
    await initSchema(pool);

    users = new PgUsersRepository(pool);
    products = new PgProductsRepository(pool);
    carts = new PgCartsRepository(pool);
    orders = new PgOrdersRepository(pool);
    payments = new PgPaymentsRepository(pool);
    transactionManager = new PgTransactionManager(pool);
    hasher = new ScryptPasswordHasher();
    tokens = new HmacTokenService('test-secret');
    gateway = new StubPaymentGateway();
    payPalGateway = new StubPayPalGateway();

    const ordersFacade = new OrdersServiceAdapter(orders);

    registerUser = new RegisterUser({ users, passwordHasher: hasher });
    loginUser = new LoginUser({ users, passwordHasher: hasher, tokens });
    createProduct = new CreateProduct({ products });
    getCart = new GetCart({ carts, stock: products });
    addCartItem = new AddCartItem({ carts, stock: products });
    placeOrder = new PlaceOrder({ carts, orders, stock: products, products, transactionManager });
    cancelOrder = new CancelOrder({ orders, stock: products, transactionManager });
    payOrder = new PayOrder({ payments, cardGateway: gateway, payPalGateway, orders: ordersFacade, transactionManager });
  });

  afterAll(async () => {
    await pool.end();
    await adminPool.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE payments, order_items, orders, cart_items, products, users CASCADE');
  });

  it('registers and authenticates a buyer through the real database', async () => {
    const user = await registerUser.execute({ email: 'buyer@example.com', password: 'password123' });
    expect(user.role).toBe('buyer');

    const { token, user: loggedIn } = await loginUser.execute({ email: 'buyer@example.com', password: 'password123' });
    expect(loggedIn.id).toBe(user.id);
    expect(tokens.verify(token)?.userId).toBe(user.id);
  });

  it('runs the full buyer journey against PostgreSQL', async () => {
    const user = await registerUser.execute({ email: 'journey@example.com', password: 'password123' });

    const product = await createProduct.execute({ name: 'Keyboard', priceKopecks: 499900, stock: 4 });

    await addCartItem.execute(user.id, product.id, 2);
    expect((await getCart.execute(user.id)).length).toBe(1);

    const order = await placeOrder.execute(user.id);
    expect(order.totalKopecks).toBe(2 * 499900);

    const after = await products.findById(product.id);
    expect(after!.stock).toBe(2);

    await payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });
    const paid = await orders.findById(order.id);
    expect(paid!.status).toBe('paid');
    expect(paid!.paidAt).not.toBeNull();

    const storedPayments = await payments.findByOrderId(order.id);
    expect(storedPayments).toHaveLength(1);
    expect(storedPayments[0]!.status).toBe('succeeded');
  });

  it('cancels an unpaid order and returns stock to the database', async () => {
    const user = await registerUser.execute({ email: 'cancel@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'Mouse', priceKopecks: 100, stock: 3 });

    await addCartItem.execute(user.id, product.id, 2);
    const order = await placeOrder.execute(user.id);
    expect((await products.findById(product.id))!.stock).toBe(1);

    const cancelled = await cancelOrder.execute(order.id, user.id, 'buyer');
    expect(cancelled.status).toBe('cancelled');
    expect((await products.findById(product.id))!.stock).toBe(3);
  });

  it('rolls back stock decrement and order creation on failure', async () => {
    const user = await registerUser.execute({ email: 'rollback@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'Cable', priceKopecks: 50, stock: 1 });

    await addCartItem.execute(user.id, product.id, 1);
    // Simulate a concurrent sale: stock drops to 0 behind the cart check.
    await products.update(product.id, { stock: 0 });

    const before = await orders.findAll();
    await expect(placeOrder.execute(user.id)).rejects.toThrow(/insufficient stock/i);
    const after = await orders.findAll();
    expect(after).toHaveLength(before.length);
    expect((await products.findById(product.id))!.stock).toBe(0);
    expect((await getCart.execute(user.id)).length).toBe(1);
  });

  it('pays an order through PayPal against PostgreSQL', async () => {
    const user = await registerUser.execute({ email: 'paypal@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'PayPal keyboard', priceKopecks: 10000, stock: 2 });

    await addCartItem.execute(user.id, product.id, 1);
    const order = await placeOrder.execute(user.id);

    const { payment } = await payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' });
    expect(payment.method).toBe('paypal');
    expect(payment.status).toBe('succeeded');
    expect(payment.providerRef).toMatch(/^PAYPAL-/);

    const stored = await payments.findByOrderId(order.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.method).toBe('paypal');

    const paid = await orders.findById(order.id);
    expect(paid!.status).toBe('paid');
  });
});
