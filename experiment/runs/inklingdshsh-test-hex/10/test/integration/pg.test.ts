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
import { StubNotificationService } from '../../src/infrastructure/notifications/stubNotificationService.js';
import { PgRefundsRepository } from '../../src/infrastructure/persistence/pgRefundsRepository.js';
import { RefundOrder } from '../../src/contexts/payments/application/refundOrder.js';
import { DeliverOrder } from '../../src/contexts/orders/application/deliverOrder.js';
import { RefundOrderItems } from '../../src/contexts/orders/application/refundOrderItems.js';
import { StartAssembly } from '../../src/contexts/orders/application/startAssembly.js';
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
  let refundsRepo: PgRefundsRepository;
  let notifications: StubNotificationService;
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
  let refundOrderItems: RefundOrderItems;
  let deliverOrder: DeliverOrder;
  let startAssembly: StartAssembly;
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
    refundsRepo = new PgRefundsRepository(pool);
    notifications = new StubNotificationService();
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
    const refundOrder = new RefundOrder({ payments, refunds: refundsRepo, cardGateway: gateway, payPalGateway });
    cancelOrder = new CancelOrder({ orders, stock: products, refunds: refundOrder, notifications, transactionManager });
    refundOrderItems = new RefundOrderItems({ orders, stock: products, refunds: refundOrder, transactionManager });
    deliverOrder = new DeliverOrder({ orders });
    startAssembly = new StartAssembly({ orders });
    payOrder = new PayOrder({ payments, cardGateway: gateway, payPalGateway, orders: ordersFacade, transactionManager });
  });

  afterAll(async () => {
    await pool.end();
    await adminPool.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE refunds, payments, order_items, orders, cart_items, products, users CASCADE');
  });

  it('registers and authenticates a buyer through the real database', async () => {
    const user = await registerUser.execute({ email: 'buyer@example.com', password: 'password123' });
    expect(user.role).toBe('buyer');

    const { token, user: loggedIn } = await loginUser.execute({ email: 'buyer@example.com', password: 'password123' });
    expect(loggedIn.id).toBe(user.id);
    expect(tokens.verify(token)?.userId).toBe(user.id);
  });

  it('persists manager and support roles through the real database', async () => {
    const passwordHash = await hasher.hash('password123');
    const manager = await users.create({ email: 'manager@example.com', passwordHash, role: 'manager' });
    const support = await users.create({ email: 'support@example.com', passwordHash, role: 'support' });
    expect(manager.role).toBe('manager');
    expect(support.role).toBe('support');

    const { token: managerToken, user: loggedInManager } = await loginUser.execute({ email: 'manager@example.com', password: 'password123' });
    expect(loggedInManager.role).toBe('manager');
    expect(tokens.verify(managerToken)?.role).toBe('manager');

    const { token: supportToken, user: loggedInSupport } = await loginUser.execute({ email: 'support@example.com', password: 'password123' });
    expect(loggedInSupport.role).toBe('support');
    expect(tokens.verify(supportToken)?.role).toBe('support');
  });

  it('runs the full buyer journey against PostgreSQL', async () => {
    const user = await registerUser.execute({ email: 'journey@example.com', password: 'password123' });

    const product = await createProduct.execute({ name: 'Keyboard', priceKopecks: 499900, stock: 4 });

    await addCartItem.execute(user.id, product.id, 2);
    expect((await getCart.execute(user.id)).length).toBe(1);

    const order = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    // 10% tier discount applies (subtotal 9998.00 RUB > 5 000.00)
    expect(order.subtotalKopecks).toBe(2 * 499900);
    expect(order.discountKopecks).toBe(Math.floor((2 * 499900 * 10) / 100));
    expect(order.totalKopecks).toBe(2 * 499900 - Math.floor((2 * 499900 * 10) / 100));
    expect(order.deliveryRegion).toBe('Moscow');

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

  it('runs a multi-currency journey against PostgreSQL', async () => {
    const user = await registerUser.execute({ email: 'multi@example.com', password: 'password123' });
    const usd = await createProduct.execute({ name: 'Usd mouse', priceKopecks: 1200, stock: 4, currency: 'USD' });
    const rub = await createProduct.execute({ name: 'Rub pad', priceKopecks: 300, stock: 2, currency: 'RUB' });

    // mixed cart — no order, no stock change
    await addCartItem.execute(user.id, usd.id, 1);
    await addCartItem.execute(user.id, rub.id, 1);
    await expect(placeOrder.execute(user.id, undefined, { region: 'Moscow' })).rejects.toThrow(/different currencies/);
    expect((await products.findById(usd.id))!.stock).toBe(4);
    expect((await products.findById(rub.id))!.stock).toBe(2);

    // EUR-only cart through a second buyer
    const eurBuyer = await registerUser.execute({ email: 'eur@example.com', password: 'password123' });
    const eur = await createProduct.execute({ name: 'Eur cable', priceKopecks: 800, stock: 2, currency: 'EUR' });
    await addCartItem.execute(eurBuyer.id, eur.id, 1);
    const eurOrder = await placeOrder.execute(eurBuyer.id, undefined, { region: 'Moscow' });
    expect(eurOrder.currency).toBe('EUR');

    const { payment } = await payOrder.execute({ orderId: eurOrder.id, userId: eurBuyer.id, method: 'card' });
    expect(payment.currency).toBe('EUR');

    // refund in EUR
    const { refunds } = await cancelOrder.execute(eurOrder.id, eurBuyer.id, 'buyer', 'test reason');
    expect(refunds[0]!.currency).toBe('EUR');
    const refundRows = await refundsRepo.findByOrderId(eurOrder.id);
    expect(refundRows).toHaveLength(1);
    expect(refundRows[0]!.currency).toBe('EUR');

    // USD order persisted with its currency
    const usdBuyer = await registerUser.execute({ email: 'usd@example.com', password: 'password123' });
    await addCartItem.execute(usdBuyer.id, usd.id, 1);
    const usdOrder = await placeOrder.execute(usdBuyer.id, undefined, { region: 'Moscow' });
    expect(usdOrder.currency).toBe('USD');
    const storedOrder = await orders.findById(usdOrder.id);
    expect(storedOrder!.currency).toBe('USD');
  });

  it('cancels an unpaid order and returns stock to the database', async () => {
    const user = await registerUser.execute({ email: 'cancel@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'Mouse', priceKopecks: 100, stock: 3 });

    await addCartItem.execute(user.id, product.id, 2);
    const order = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    expect((await products.findById(product.id))!.stock).toBe(1);

    const { order: cancelled, refunds } = await cancelOrder.execute(order.id, user.id, 'buyer', 'test reason');
    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(0);
    expect((await products.findById(product.id))!.stock).toBe(3);
  });

  it('rolls back stock decrement and order creation on failure', async () => {
    const user = await registerUser.execute({ email: 'rollback@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'Cable', priceKopecks: 50, stock: 1 });

    await addCartItem.execute(user.id, product.id, 1);
    // Simulate a concurrent sale: stock drops to 0 behind the cart check.
    await products.update(product.id, { stock: 0 });

    const before = await orders.findAll();
    await expect(placeOrder.execute(user.id, undefined, { region: 'Moscow' })).rejects.toThrow(/insufficient stock/i);
    const after = await orders.findAll();
    expect(after).toHaveLength(before.length);
    expect((await products.findById(product.id))!.stock).toBe(0);
    expect((await getCart.execute(user.id)).length).toBe(1);
  });

  it('rejects paying an order below 100.00 RUB against PostgreSQL', async () => {
    const user = await registerUser.execute({ email: 'small@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'Small', priceKopecks: 5000, stock: 2 });

    await addCartItem.execute(user.id, product.id, 1);
    const order = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });

    await expect(payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' }))
      .rejects.toThrow(/minimum payable/);

    const storedOrder = await orders.findById(order.id);
    expect(storedOrder!.status).toBe('pending_payment');
    await expect(payments.findByOrderId(order.id)).resolves.toHaveLength(0);
  });

  it('pays an order through PayPal against PostgreSQL', async () => {
    const user = await registerUser.execute({ email: 'paypal@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'PayPal keyboard', priceKopecks: 10000, stock: 2 });

    await addCartItem.execute(user.id, product.id, 1);
    const order = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });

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

  it('persists a discounted order and pays the discounted amount against PostgreSQL', async () => {
    const user = await registerUser.execute({ email: 'discount@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'Discountable', priceKopecks: 600_000, stock: 2 });

    await addCartItem.execute(user.id, product.id, 1);
    const order = await placeOrder.execute(user.id, 'sale20', { region: 'Moscow' });

    expect(order.promoCode).toBe('SALE20');
    expect(order.subtotalKopecks).toBe(600_000);
    expect(order.discountKopecks).toBe(120_000);
    expect(order.totalKopecks).toBe(480_000);

    const stored = await orders.findById(order.id);
    expect(stored!.promoCode).toBe('SALE20');
    expect(stored!.subtotalKopecks).toBe(600_000);
    expect(stored!.discountKopecks).toBe(120_000);
    expect(stored!.totalKopecks).toBe(480_000);

    await payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });
    const storedPayments = await payments.findByOrderId(order.id);
    expect(storedPayments[0]!.amountKopecks).toBe(480_000);
  });

  it('refunds part of a paid order through the real database — items, stock, provider rows', async () => {
    const passwordHash = await hasher.hash('password123');
    const manager = await users.create({ email: 'manager@example.com', passwordHash, role: 'manager', region: 'Moscow' });
    const user = await registerUser.execute({ email: 'refund-pg@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'Refundable mouse', priceKopecks: 6000, stock: 4 });

    await addCartItem.execute(user.id, product.id, 2);
    const order = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });
    expect((await products.findById(product.id))!.stock).toBe(2);

    const result = await refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'refund reason',
    }, 'Moscow');

    expect(result.amountKopecks).toBe(6000);
    expect(result.order.status).toBe('paid');
    expect((await products.findById(product.id))!.stock).toBe(3);

    // persisted — one row with the item breakdown
    const rows = await refundsRepo.findByOrderId(order.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.amountKopecks).toBe(6000);
    expect(rows[0]!.items).toEqual([{ productId: product.id, quantity: 1 }]);
    expect(rows[0]!.reason).toBe('refund reason');
    expect(rows[0]!.method).toBe('card');

    // a second partial refund (the other unit) refunds the remaining balance
    const second = await refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'second refund',
    }, 'Moscow');
    expect(second.amountKopecks).toBe(6000);
    expect((await products.findById(product.id))!.stock).toBe(4);
    expect(await refundsRepo.findByOrderId(order.id)).toHaveLength(2);

    // cancel now — only the (zero) remaining payment is refunded, stock returns
    const { order: cancelled, refunds } = await cancelOrder.execute(order.id, user.id, 'buyer', 'buyer cancellation');
    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(0);
    // full stock back: 4 - 2 placed + 2 refunded + 0 remaining items (both refunded) → 4
    expect((await products.findById(product.id))!.stock).toBe(4);
  });

  it('cancels a paid order: refund, stock back, notification, persisted in the database', async () => {
    const user = await registerUser.execute({ email: 'refund@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'Mouse', priceKopecks: 6000, stock: 3 });

    await addCartItem.execute(user.id, product.id, 2);
    const order = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    expect((await products.findById(product.id))!.stock).toBe(1);

    await payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' });

    const { order: cancelled, refunds } = await cancelOrder.execute(order.id, user.id, 'buyer', 'test reason');
    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.method).toBe('paypal');
    expect((await products.findById(product.id))!.stock).toBe(3);

    // refund row persisted
    const refundRows = await refundsRepo.findByOrderId(order.id);
    expect(refundRows).toHaveLength(1);
    expect(refundRows[0]!.method).toBe('paypal');
    expect(refundRows[0]!.amountKopecks).toBe(2 * 6000);
    expect(refundRows[0]!.status).toBe('succeeded');
    expect(refundRows[0]!.reason).toBe('test reason');

    // notification recorded
    expect(notifications.sent.length).toBeGreaterThanOrEqual(1);
    const notification = notifications.sent[notifications.sent.length - 1]!;
    expect(notification).toMatchObject({
      orderId: order.id,
      refunded: true,
      refunds: [{ method: 'paypal', amountKopecks: 2 * 6000, providerRef: expect.stringMatching(/^PAYPAL-REFUND-/) }],
    });
  });

  it('marks a paid order delivered and forbids cancellation of a delivered order', async () => {
    const user = await registerUser.execute({ email: 'deliver@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'Keyboard', priceKopecks: 12000, stock: 2 });

    await addCartItem.execute(user.id, product.id, 1);
    const order = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    // a pending order cannot be delivered
    const productB = await createProduct.execute({ name: 'Mouse', priceKopecks: 500, stock: 1 });
    await addCartItem.execute(user.id, productB.id, 1);
    const pending = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await expect(deliverOrder.execute(pending.id, 'admin')).rejects.toThrow(/paid/);

    const delivered = await deliverOrder.execute(order.id, 'admin');
    expect(delivered.status).toBe('delivered');
    expect(delivered.deliveredAt).not.toBeNull();
    expect(delivered.paidAt).not.toBeNull();

    const after = await orders.findById(order.id);
    expect(after!.status).toBe('delivered');

    await expect(cancelOrder.execute(order.id, user.id, 'buyer', 'test reason')).rejects.toThrow(/delivered/);
  });

  it('blocks cancellation of an order once assembly has started (paid and unpaid)', async () => {
    const user = await registerUser.execute({ email: 'assembly@example.com', password: 'password123' });
    const passwordHash = await hasher.hash('password123');
    await users.create({ email: 'assembly-admin@example.com', passwordHash, role: 'admin' });
    const product = await createProduct.execute({ name: 'Assembly mouse', priceKopecks: 12000, stock: 3 });

    // unpaid order: assembly started (admin sets the marker) → cancel rejected, stock untouched
    await addCartItem.execute(user.id, product.id, 1);
    const unpaid = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    const started = await startAssembly.execute(unpaid.id, 'admin');
    expect(started.assemblyStartedAt).not.toBeNull();

    const stored = await orders.findById(unpaid.id);
    expect(stored!.assemblyStartedAt).not.toBeNull();

    await expect(cancelOrder.execute(unpaid.id, user.id, 'buyer', 'too late'))
      .rejects.toThrow(/assembly/);
    expect((await products.findById(product.id))!.stock).toBe(2); // not returned

    // paid order: assembly started → cancel rejected, refund not created
    await addCartItem.execute(user.id, product.id, 1);
    const paidOrder = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await payOrder.execute({ orderId: paidOrder.id, userId: user.id, method: 'card' });
    await startAssembly.execute(paidOrder.id, 'admin');

    await expect(cancelOrder.execute(paidOrder.id, user.id, 'buyer', 'too late'))
      .rejects.toThrow(/assembly/);
    const refundRows = await refundsRepo.findByOrderId(paidOrder.id);
    expect(refundRows).toHaveLength(0);

    // the order can still be delivered after assembly
    const delivered = await deliverOrder.execute(paidOrder.id, 'admin');
    expect(delivered.status).toBe('delivered');
  });

  it('pays an order in parts and refunds every payment on cancellation against PostgreSQL', async () => {
    const user = await registerUser.execute({ email: 'partial@example.com', password: 'password123' });
    const product = await createProduct.execute({ name: 'Partialable', priceKopecks: 6_000, stock: 2 });

    await addCartItem.execute(user.id, product.id, 2);
    const order = await placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    expect(order.totalKopecks).toBe(12_000);

    // first installment — 4 000 via card
    const first = await payOrder.execute({ orderId: order.id, userId: user.id, method: 'card', amountKopecks: 4_000 });
    expect(first.paidInFull).toBe(false);
    let storedOrder = await orders.findById(order.id);
    expect(storedOrder!.status).toBe('pending_payment');

    // second installment — the remaining 8 000 via PayPal
    const second = await payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' });
    expect(second.paidInFull).toBe(true);
    storedOrder = await orders.findById(order.id);
    expect(storedOrder!.status).toBe('paid');

    // both payments persisted
    const storedPayments = await payments.findByOrderId(order.id);
    expect(storedPayments).toHaveLength(2);
    expect(storedPayments.map((p) => p.amountKopecks).sort()).toEqual([4_000, 8_000]);
    expect(storedPayments.map((p) => p.method).sort()).toEqual(['card', 'paypal']);

    // cancellation refunds both payments through their own providers
    const { refunds } = await cancelOrder.execute(order.id, user.id, 'buyer', 'test reason');
    expect(refunds).toHaveLength(2);
    const refundRows = await refundsRepo.findByOrderId(order.id);
    expect(refundRows).toHaveLength(2);
    expect(refundRows.map((r) => r.amountKopecks).sort()).toEqual([4_000, 8_000]);
    expect(refundRows.map((r) => r.method).sort()).toEqual(['card', 'paypal']);
    expect(refundRows.every((r) => r.reason === 'test reason')).toBe(true);
  });

  it('persists deliveryRegion and scopes staff orders by region against PostgreSQL', async () => {
    const buyer = await registerUser.execute({ email: 'regional-buyer@example.com', password: 'password123' });
    const otherBuyer = await registerUser.execute({ email: 'regional-other@example.com', password: 'password123' });
    const manager = await users.create({
      email: 'regional-manager@example.com',
      passwordHash: await hasher.hash('password123'),
      role: 'manager',
      region: 'Moscow',
    });

    const product = await createProduct.execute({ name: 'Regional', priceKopecks: 5_000, stock: 5 });

    await addCartItem.execute(buyer.id, product.id, 1);
    const moscowOrder = await placeOrder.execute(buyer.id, undefined, { region: 'Moscow', street: 'Lenina 5' });
    expect(moscowOrder.deliveryRegion).toBe('Moscow');

    await addCartItem.execute(otherBuyer.id, product.id, 1);
    await placeOrder.execute(otherBuyer.id, undefined, { region: 'SPb' });

    // the Moscow manager sees only the Moscow order
    const visible = await orders.findByRegion('Moscow');
    expect(visible.map((o) => o.id)).toContain(moscowOrder.id);
    const spbOrders = await orders.findByRegion('SPb');
    expect(spbOrders).toHaveLength(1);
    expect(spbOrders[0]!.deliveryRegion).toBe('SPb');
    const spbOrder = spbOrders[0]!;
    expect(visible.map((o) => o.id)).not.toContain(spbOrder.id);

    // the order row carries the region in the database
    const stored = await orders.findById(moscowOrder.id);
    expect(stored!.deliveryRegion).toBe('Moscow');

    // manager cancellation is region-scoped: moscow order ok, SPb order forbidden
    await expect(
      cancelOrder.execute(moscowOrder.id, manager.id, 'manager', 'test reason', 'Moscow'),
    ).resolves.toMatchObject({ order: expect.objectContaining({ id: moscowOrder.id, status: 'cancelled' }) });
    await expect(
      cancelOrder.execute(spbOrder.id, manager.id, 'manager', 'test reason', 'Moscow'),
    ).rejects.toThrow(/region/);

    // case-insensitive region matching
    expect((await orders.findByRegion('moscow')).map((o) => o.id)).toContain(moscowOrder.id);
  });
});
