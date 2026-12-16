import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { after, before, test } from 'node:test';
import { composeApp, composeUsers } from '../src/composition';
import { configuredPort, requiredEnv } from '../src/config';
import { database, migrate } from '../src/infrastructure/database';
import type { Product as CatalogProduct } from '../src/catalog/domain';
import type { DeliveryAddress, Order as DomainOrder, OrderItem } from '../src/orders/domain';
import type { OrderReturn } from '../src/orders/returns';
import { PayPalAdapter } from '../src/payments/infrastructure/paypal-adapter';
import type { Currency } from '../src/shared/currency';
import type { User } from '../src/users/contract';

const schema = `shop_test_${randomUUID().replaceAll('-', '')}`;
const pool = database(requiredEnv('DATABASE_URL'), schema);
const password = 'test-password-123';
const port = configuredPort();
const defaultAddress = { region: 'moscow', addressLine: '15 Test Street' };
let server: Server | undefined;
let adminToken: string;
let managerToken: string;
let supportToken: string;

type Session = { user: User; token: string; expiresAt: string };
type Product = CatalogProduct & { priceKopecks?: number };
type Order = Omit<DomainOrder, 'items'> & {
  totalKopecks?: number;
  items: (OrderItem & { unitPriceKopecks?: number })[];
};
type Cart = { product: Product; quantity: number }[];

async function request(path: string, method: string, token?: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body: JSON.stringify(body) });
}

async function expectStatus<T = unknown>(response: Response, status: number): Promise<T> {
  const text = await response.text();
  assert.equal(response.status, status, text);
  return text ? JSON.parse(text) as T : undefined as T;
}

async function expectError(response: Response, status: number, error: string) {
  assert.equal((await expectStatus<{ error: string }>(response, status)).error, error);
}

async function login(email: string): Promise<Session> {
  return expectStatus<Session>(await request('/auth/login', 'POST', undefined, { email, password }), 200);
}

async function customer(region = defaultAddress.region): Promise<Session> {
  const email = `${randomUUID()}@example.test`;
  await expectStatus(await request('/auth/register', 'POST', undefined, { email, password, region }), 201);
  return login(email);
}

async function product(name: string, stock: number, priceMinorUnits = 12_345, currency: Currency = 'RUB'): Promise<Product> {
  return expectStatus<Product>(await request('/products', 'POST', adminToken, { name, priceMinorUnits, currency, stock }), 201);
}

async function setQuantity(token: string, productId: string, quantity: number) {
  await expectStatus(await request(`/cart/items/${productId}`, 'PUT', token, { quantity }), 204);
}

function submitOrder(token: string, promoCode?: string, deliveryAddress: DeliveryAddress = defaultAddress) {
  return request('/orders', 'POST', token, { deliveryAddress, promoCode });
}

async function checkout(token: string, promoCode?: string, deliveryAddress?: DeliveryAddress): Promise<Order> {
  return expectStatus<Order>(await submitOrder(token, promoCode, deliveryAddress), 201);
}

function cancelOrder(orderId: string, token: string, reason = 'Order is no longer needed') {
  return request(`/orders/${orderId}/cancel`, 'POST', token, { reason });
}

function refundItems(orderId: string, token: string, items: { productId: string; quantity: number }[]) {
  return request(`/orders/${orderId}/refunds`, 'POST', token, { items });
}

async function stock(id: string): Promise<number> {
  const products = await expectStatus<Product[]>(await request('/products', 'GET'), 200);
  const entry = products.find(product => product.id === id);
  assert.ok(entry);
  return entry.stock;
}

before(async () => {
  await migrate(pool, schema);
  await migrate(pool, schema);
  const users = composeUsers(pool);
  await users.createStaff('admin', 'admin@example.test', password, defaultAddress.region);
  await users.createStaff('manager', 'manager@example.test', password, defaultAddress.region);
  await users.createStaff('support', 'support@example.test', password, defaultAddress.region);
  server = composeApp(pool).listen(port, '127.0.0.1');
  await once(server, 'listening');
  adminToken = (await login('admin@example.test')).token;
  const manager = await login('manager@example.test');
  const support = await login('support@example.test');
  assert.equal(manager.user.role, 'manager');
  assert.equal(support.user.role, 'support');
  managerToken = manager.token;
  supportToken = support.token;
});

after(async () => {
  try {
    if (server?.listening) {
      const activeServer = server;
      await new Promise<void>((resolve, reject) => {
        activeServer.close(error => error ? reject(error) : resolve());
      });
    }
  } finally {
    try {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await pool.end();
    }
  }
});

test('registers customers and authenticates them, with admin accounts provisioned separately', async () => {
  const email = 'Alice@Example.test';
  const region = '  Moscow  ';
  const account = await expectStatus<User>(
    await request('/auth/register', 'POST', undefined, { email, password, region, role: 'admin' }), 201,
  );
  assert.deepEqual(account, { id: account.id, email: email.toLowerCase(), role: 'customer', region: 'moscow' });
  for (const role of ['manager', 'support']) {
    const registered = await expectStatus<User>(
      await request('/auth/register', 'POST', undefined, { email: `${role}-claim@example.test`, password, region, role }), 201,
    );
    assert.equal(registered.role, 'customer');
  }
  await expectError(await request('/auth/register', 'POST', undefined, { email, password, region }), 409, 'EMAIL_TAKEN');
  await expectError(await request('/auth/register', 'POST', undefined, { email: 'bad', password, region }), 400, 'INVALID_INPUT');
  await expectError(await request('/auth/register', 'POST', undefined, { email, password }), 400, 'INVALID_INPUT');
  await expectError(
    await request('/auth/login', 'POST', undefined, { email, password: 'wrong-password' }), 401, 'UNAUTHENTICATED',
  );
  const session = await login(email);
  assert.deepEqual(session.user, account);
  assert.ok(Date.parse(session.expiresAt) > Date.now());
  assert.equal((await login('admin@example.test')).user.role, 'admin');
  const stored = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [account.id]);
  assert.notEqual(stored.rows[0].password_hash, password);
  const sessions = await pool.query<{ token_hash: string }>('SELECT token_hash FROM sessions WHERE user_id = $1', [account.id]);
  assert.notEqual(sessions.rows[0].token_hash, session.token);
  await expectError(await request('/orders', 'GET'), 401, 'UNAUTHENTICATED');
  await expectError(await request('/orders', 'GET', 'a'.repeat(43)), 401, 'UNAUTHENTICATED');
  await pool.query("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [account.id]);
  await expectError(await request('/orders', 'GET', session.token), 401, 'UNAUTHENTICATED');
});

test('shows catalog currencies and minor units, with the legacy price field supported for RUB', async () => {
  const buyer = await customer();
  const body = { name: 'Tea', stock: 7, priceKopecks: 321 };
  await expectError(await request('/products', 'POST', buyer.token, body), 403, 'FORBIDDEN');
  await expectError(await request('/products', 'POST', adminToken, { ...body, priceKopecks: 3.21 }), 400, 'INVALID_INPUT');
  await expectError(await request('/products', 'POST', adminToken, { ...body, stock: -1 }), 400, 'INVALID_INPUT');
  const created = await expectStatus<Product>(await request('/products', 'POST', adminToken, body), 201);
  const usd = await product('Tea in USD', 7, 321, 'USD');
  const eur = await product('Tea in EUR', 7, 321, 'EUR');
  await expectError(
    await request('/products', 'POST', adminToken, { name: 'Tea', stock: 7, currency: 'GBP', priceMinorUnits: 321 }),
    400,
    'INVALID_INPUT',
  );
  await expectError(await request('/products', 'POST', adminToken, { ...body, currency: 'USD' }), 400, 'INVALID_INPUT');
  await expectError(
    await request('/products', 'POST', adminToken, { name: 'Tea', stock: 7, currency: 'USD', priceMinorUnits: 3.21 }),
    400,
    'INVALID_INPUT',
  );
  const list = await expectStatus<Product[]>(await request('/products', 'GET'), 200);
  assert.deepEqual(list.find(entry => entry.id === created.id), {
    id: created.id, ...body, currency: 'RUB', priceMinorUnits: body.priceKopecks,
  });
  assert.deepEqual(list.find(entry => entry.id === usd.id), {
    id: usd.id, name: 'Tea in USD', stock: 7, currency: 'USD', priceMinorUnits: 321,
  });
  assert.deepEqual(list.find(entry => entry.id === eur.id), {
    id: eur.id, name: 'Tea in EUR', stock: 7, currency: 'EUR', priceMinorUnits: 321,
  });
});

test('isolates carts, replaces quantities, and removes items', async () => {
  const buyer = await customer();
  const other = await customer();
  const item = await product('Cart item', 10);
  const path = `/cart/items/${item.id}`;
  await expectError(await request('/cart', 'GET', adminToken), 403, 'FORBIDDEN');
  await expectError(await submitOrder(buyer.token), 409, 'EMPTY_CART');
  await expectError(await request(path, 'PUT', buyer.token, { quantity: -1 }), 400, 'INVALID_INPUT');
  await expectError(
    await request(`/cart/items/${randomUUID()}`, 'PUT', buyer.token, { quantity: 1 }), 404, 'NOT_FOUND',
  );
  await setQuantity(buyer.token, item.id, 1);
  await setQuantity(buyer.token, item.id, 3);
  assert.deepEqual(await expectStatus<Cart>(await request('/cart', 'GET', buyer.token), 200), [
    { product: item, quantity: 3 },
  ]);
  assert.deepEqual(await expectStatus<Cart>(await request('/cart', 'GET', other.token), 200), []);
  await expectStatus(await request(path, 'DELETE', buyer.token), 204);
  assert.deepEqual(await expectStatus<Cart>(await request('/cart', 'GET', buyer.token), 200), []);
  assert.equal(await stock(item.id), 10);
});

test('checks out all cart items, records exact prices and restricts order visibility', async () => {
  const buyer = await customer();
  const other = await customer();
  const first = await product('First item', 10, 2_000_000_000);
  const second = await product('Second item', 10, 55);
  await setQuantity(buyer.token, first.id, 2);
  await setQuantity(buyer.token, second.id, 3);
  const order = await checkout(buyer.token);
  assert.equal(order.status, 'pending_payment');
  assert.equal(order.customerId, buyer.user.id);
  assert.equal(order.currency, 'RUB');
  assert.equal(order.subtotalMinorUnits, 4_000_000_165);
  assert.equal(order.discountMinorUnits, 400_000_016);
  assert.equal(order.totalMinorUnits, 3_600_000_149);
  assert.equal(order.totalKopecks, 3_600_000_149);
  assert.deepEqual(order.items.find(item => item.productId === first.id), {
    productId: first.id, quantity: 2, name: first.name,
    unitPriceMinorUnits: first.priceMinorUnits, unitPriceKopecks: first.priceMinorUnits, returnedQuantity: 0,
  });
  assert.equal(await stock(first.id), 8);
  assert.equal(await stock(second.id), 7);
  assert.deepEqual(await expectStatus<Cart>(await request('/cart', 'GET', buyer.token), 200), []);

  await setQuantity(other.token, second.id, 1);
  const otherOrder = await checkout(other.token);
  assert.deepEqual(await expectStatus<Order[]>(await request('/orders', 'GET', buyer.token), 200), [order]);
  assert.deepEqual(await expectStatus<Order[]>(await request('/orders', 'GET', other.token), 200), [otherOrder]);
  const all = await expectStatus<Order[]>(await request('/orders', 'GET', adminToken), 200);
  assert.ok(all.some(entry => entry.id === order.id));
  assert.ok(all.some(entry => entry.id === otherOrder.id));
  assert.deepEqual(await expectStatus<Order[]>(await request('/orders', 'GET', managerToken), 200), all);
  assert.deepEqual(await expectStatus<Order>(await request(`/orders/${order.id}`, 'GET', managerToken), 200), order);
  assert.deepEqual(await expectStatus<Order>(await request(`/orders/${order.id}`, 'GET', adminToken), 200), order);
  await expectError(await request(`/orders/${order.id}`, 'GET', other.token), 404, 'NOT_FOUND');
  await expectError(
    await request(`/orders/${order.id}/pay`, 'POST', other.token, { cardToken: 'tok_visa' }), 404, 'NOT_FOUND',
  );
  await expectError(await cancelOrder(order.id, other.token), 404, 'NOT_FOUND');
});

test('checkout requires a delivery region and address, and normalizes the region', async () => {
  const buyer = await customer('kazan');
  const item = await product('Address validation', 2);
  await setQuantity(buyer.token, item.id, 1);
  for (const body of [
    {},
    { deliveryAddress: null },
    { deliveryAddress: { region: '  ', addressLine: '15 Test Street' } },
    { deliveryAddress: { region: 'Moscow', addressLine: '\t' } },
  ]) {
    await expectError(await request('/orders', 'POST', buyer.token, body), 400, 'INVALID_INPUT');
  }
  assert.equal(await stock(item.id), 2);
  const order = await checkout(buyer.token, undefined, { region: '  MOSCOW  ', addressLine: '  15 Test Street  ' });
  assert.deepEqual(order.deliveryAddress, defaultAddress);
});

test('staff access orders and payments by delivery region, while buyers access their own orders in any region', async () => {
  const buyer = await customer('kazan');
  const item = await product('Regional payment', 2);
  await setQuantity(buyer.token, item.id, 1);
  const local = await checkout(buyer.token, undefined, { ...defaultAddress, region: 'MOSCOW' });
  await setQuantity(buyer.token, item.id, 1);
  const remote = await checkout(buyer.token, undefined, { region: 'Kazan', addressLine: '25 Other Street' });
  for (const order of [local, remote]) {
    await expectStatus(await request(`/orders/${order.id}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }), 200);
  }
  const remotePath = `/orders/${remote.id}`;

  const own = await expectStatus<Order[]>(await request('/orders', 'GET', buyer.token), 200);
  assert.deepEqual(own.map(order => order.id).sort(), [local.id, remote.id].sort());
  assert.deepEqual((await expectStatus<Order>(await request(remotePath, 'GET', buyer.token), 200)).deliveryAddress, {
    region: 'kazan', addressLine: '25 Other Street',
  });
  for (const token of [managerToken, adminToken]) {
    const visible = await expectStatus<Order[]>(await request('/orders', 'GET', token), 200);
    assert.ok(visible.some(order => order.id === local.id));
    assert.ok(visible.every(order => order.deliveryAddress?.region === 'moscow'));
    await expectError(await request(remotePath, 'GET', token), 404, 'NOT_FOUND');
    await expectError(await cancelOrder(remote.id, token), 404, 'NOT_FOUND');
    await expectError(await refundItems(remote.id, token, [{ productId: item.id, quantity: 1 }]), 404, 'NOT_FOUND');
  }
  await expectError(await request(`${remotePath}/start-assembly`, 'POST', adminToken), 404, 'NOT_FOUND');
  await expectError(await request(`${remotePath}/deliver`, 'POST', adminToken), 404, 'NOT_FOUND');

  const localPayments = await expectStatus<{ orderId: string }[]>(await request('/payments', 'GET', supportToken), 200);
  assert.ok(localPayments.some(payment => payment.orderId === local.id));
  assert.ok(localPayments.every(payment => payment.orderId !== remote.id));
  await composeUsers(pool).createStaff('support', 'support-kazan@example.test', password, 'KAZAN');
  const kazanSupport = await login('support-kazan@example.test');
  const kazanPayments = await expectStatus<{ orderId: string }[]>(await request('/payments', 'GET', kazanSupport.token), 200);
  assert.deepEqual(kazanPayments.map(payment => payment.orderId), [remote.id]);

  const cancelled = await expectStatus<Order>(await cancelOrder(local.id, managerToken), 200);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal((await pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [local.id])).rowCount, 1);
  assert.equal((await expectStatus<Order>(await request(remotePath, 'GET', buyer.token), 200)).status, 'paid');
});

test('legacy orders remain visible to the buyer without granting access to regionless staff', async () => {
  const buyer = await customer();
  const item = await product('Legacy delivery', 1);
  await setQuantity(buyer.token, item.id, 1);
  const order = await checkout(buyer.token);
  await pool.query('UPDATE orders SET delivery_region = NULL, delivery_address_line = NULL WHERE id = $1', [order.id]);
  const path = `/orders/${order.id}`;
  assert.equal((await expectStatus<Order>(await request(path, 'GET', buyer.token), 200)).deliveryAddress, null);
  await expectError(await request(path, 'GET', adminToken), 404, 'NOT_FOUND');

  const email = 'legacy-manager@example.test';
  const users = composeUsers(pool);
  await users.createStaff('manager', email, password, defaultAddress.region);
  await pool.query('UPDATE users SET region = NULL WHERE email = $1', [email]);
  const session = await login(email);
  assert.equal(session.user.region, null);
  await expectError(await request('/orders', 'GET', session.token), 403, 'FORBIDDEN');
  await users.assignRegion(email, defaultAddress.region);
  const assigned = await expectStatus<Order[]>(await request('/orders', 'GET', session.token), 200);
  assert.ok(assigned.length > 0);
  assert.ok(assigned.every(entry => entry.deliveryAddress?.region === defaultAddress.region));
});

test('support can read payments but cannot cancel or refund orders', async () => {
  const buyer = await customer();
  const item = await product('Support payment', 5, 725, 'EUR');
  await setQuantity(buyer.token, item.id, 2);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}`;
  await expectStatus(await request(`${path}/pay`, 'POST', buyer.token, { method: 'paypal', approvalId: 'pp_approved' }), 200);

  const payments = await expectStatus<{ id: string; orderId: string }[]>(await request('/payments', 'GET', supportToken), 200);
  const payment = payments.find(payment => payment.orderId === order.id);
  assert.ok(payment);
  assert.deepEqual(payment, {
    id: payment.id, orderId: order.id, currency: 'EUR', method: 'paypal',
    amountMinorUnits: 1450, reference: `capture-pp-${payment.id}`,
  });
  await expectError(await request('/payments', 'GET'), 401, 'UNAUTHENTICATED');
  for (const token of [buyer.token, managerToken, adminToken]) {
    await expectError(await request('/payments', 'GET', token), 403, 'FORBIDDEN');
  }
  await expectError(await request('/orders', 'GET', supportToken), 403, 'FORBIDDEN');
  await expectError(await request(path, 'GET', supportToken), 403, 'FORBIDDEN');
  await expectError(await cancelOrder(order.id, supportToken), 403, 'FORBIDDEN');
  assert.equal((await expectStatus<Order>(await request(path, 'GET', buyer.token), 200)).status, 'paid');
  assert.equal((await pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [order.id])).rowCount, 0);
  assert.equal(await stock(item.id), 3);
});

test('an administrator can cancel another user’s paid and unpaid orders', async () => {
  const buyer = await customer();
  const item = await product('Administrator cancellation', 5);
  await setQuantity(buyer.token, item.id, 2);
  const unpaid = await checkout(buyer.token);
  await setQuantity(buyer.token, item.id, 2);
  const paid = await checkout(buyer.token);
  await expectStatus(await request(`/orders/${paid.id}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }), 200);

  const reason = 'Buyer requested cancellation';
  for (const order of [unpaid, paid]) {
    const result = await expectStatus<Order>(await cancelOrder(order.id, adminToken, reason), 200);
    assert.deepEqual(result, { ...order, status: 'cancelled' });
  }
  assert.equal(await stock(item.id), 5);
  const refunds = await pool.query('SELECT order_id, reason FROM refunds WHERE order_id = ANY($1::uuid[])', [[unpaid.id, paid.id]]);
  assert.deepEqual(refunds.rows, [{ order_id: paid.id, reason }]);
  const notice = await pool.query(
    'SELECT customer_id, refunded, reason FROM order_cancellation_notifications WHERE order_id = $1', [paid.id],
  );
  assert.deepEqual(notice.rows, [{ customer_id: buyer.user.id, refunded: true, reason }]);
});

test('checkout rejects a mixed-currency cart without losing items or stock', async () => {
  const buyer = await customer();
  const usd = await product('USD item', 6, 125, 'USD');
  const eur = await product('EUR item', 4, 225, 'EUR');
  const anotherUsd = await product('Second USD item', 3, 10, 'USD');
  await setQuantity(buyer.token, usd.id, 2);
  await setQuantity(buyer.token, eur.id, 1);
  await setQuantity(buyer.token, anotherUsd.id, 3);

  const cart = await expectStatus<Cart>(await request('/cart', 'GET', buyer.token), 200);
  assert.deepEqual(cart.map(item => item.product.currency).sort(), ['EUR', 'USD', 'USD']);
  await expectError(await submitOrder(buyer.token), 409, 'MIXED_CURRENCIES');
  assert.deepEqual(await expectStatus<Cart>(await request('/cart', 'GET', buyer.token), 200), cart);
  assert.equal(await stock(usd.id), 6);
  assert.equal(await stock(eur.id), 4);
  assert.equal(await stock(anotherUsd.id), 3);
  assert.deepEqual(await expectStatus<Order[]>(await request('/orders', 'GET', buyer.token), 200), []);

  await expectStatus(await request(`/cart/items/${eur.id}`, 'DELETE', buyer.token), 204);
  const order = await checkout(buyer.token);
  assert.equal(order.currency, 'USD');
  assert.equal(order.totalMinorUnits, 280);
  assert.equal(order.totalKopecks, undefined);
  assert.deepEqual(order.items.find(item => item.productId === usd.id), {
    productId: usd.id, quantity: 2, name: usd.name, unitPriceMinorUnits: 125, returnedQuantity: 0,
  });
});

test('checkout prices orders with the larger of the applicable discounts', async () => {
  const buyer = await customer();
  for (const { currency, subtotal, promoCode, discount } of [
    { currency: 'RUB', subtotal: 500_000, discount: 0 },
    { currency: 'RUB', subtotal: 500_001, discount: 50_000 },
    { currency: 'RUB', subtotal: 500_009, promoCode: 'SALE20', discount: 100_001 },
    { currency: 'RUB', subtotal: 12_500, promoCode: 'SALE20', discount: 2_500 },
    { currency: 'USD', subtotal: 500_001, discount: 0 },
    { currency: 'EUR', subtotal: 500_009, promoCode: 'SALE20', discount: 100_001 },
  ] as const) {
    const item = await product(`Priced item in ${currency}`, 1, subtotal, currency);
    await setQuantity(buyer.token, item.id, 1);
    const order = await checkout(buyer.token, promoCode);
    assert.equal(order.subtotalMinorUnits, subtotal);
    assert.equal(order.discountMinorUnits, discount);
    assert.equal(order.totalMinorUnits, subtotal - discount);
    assert.equal(order.items[0].unitPriceMinorUnits, subtotal);
    assert.equal(order.promoCode, promoCode ?? null);
    assert.deepEqual(await expectStatus<Order>(await request(`/orders/${order.id}`, 'GET', buyer.token), 200), order);
  }
});

test('an unknown promo code leaves the cart and stock intact', async () => {
  const buyer = await customer();
  const item = await product('Item for invalid promo', 3);
  await setQuantity(buyer.token, item.id, 1);
  await expectError(await submitOrder(buyer.token, 'UNKNOWN'), 400, 'INVALID_INPUT');
  assert.deepEqual(await expectStatus<Cart>(await request('/cart', 'GET', buyer.token), 200), [
    { product: item, quantity: 1 },
  ]);
  assert.equal(await stock(item.id), 3);
  assert.deepEqual(await expectStatus<Order[]>(await request('/orders', 'GET', buyer.token), 200), []);
});

test('payment, minimum payment validation, and refund use the discounted amount', async () => {
  const buyer = await customer();
  const tooSmall = await product('Discount brings order below minimum', 1, 12_498);
  await setQuantity(buyer.token, tooSmall.id, 1);
  const discounted = await checkout(buyer.token, 'SALE20');
  assert.equal(discounted.totalMinorUnits, 9_999);
  await expectError(
    await request(`/orders/${discounted.id}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }),
    409,
    'ORDER_BELOW_PAYMENT_MINIMUM',
  );
  assert.equal((await pool.query('SELECT 1 FROM payments WHERE order_id = $1', [discounted.id])).rowCount, 0);

  const atMinimum = await product('Discount brings order to the minimum', 1, 12_500);
  await setQuantity(buyer.token, atMinimum.id, 1);
  const order = await checkout(buyer.token, 'SALE20');
  assert.equal(order.totalMinorUnits, 10_000);
  await expectStatus(await request(`/orders/${order.id}/pay`, 'POST', buyer.token, {
    method: 'paypal', approvalId: 'pp_approved',
  }), 200);
  await expectStatus(await cancelOrder(order.id, buyer.token), 200);
  const payment = await pool.query('SELECT amount_minor_units FROM payments WHERE order_id = $1', [order.id]);
  const refund = await pool.query('SELECT amount_minor_units FROM refunds WHERE order_id = $1', [order.id]);
  assert.deepEqual(payment.rows, [{ amount_minor_units: '10000' }]);
  assert.deepEqual(refund.rows, [{ amount_minor_units: '10000' }]);
});

test('rolls back earlier reservations and preserves the cart if any item is short of stock', async () => {
  const buyer = await customer();
  const items = [await product('Rollback A', 3), await product('Rollback B', 3)];
  items.sort((a, b) => a.id.localeCompare(b.id));
  await setQuantity(buyer.token, items[0].id, 1);
  await setQuantity(buyer.token, items[1].id, 4);
  await expectError(await submitOrder(buyer.token), 409, 'INSUFFICIENT_STOCK');
  assert.equal(await stock(items[0].id), 3);
  assert.equal(await stock(items[1].id), 3);
  assert.deepEqual(await expectStatus<Cart>(await request('/cart', 'GET', buyer.token), 200), [
    { product: items[0], quantity: 1 }, { product: items[1], quantity: 4 },
  ]);
  assert.deepEqual(await expectStatus<Order[]>(await request('/orders', 'GET', buyer.token), 200), []);
});

for (const { currency, minimum, payment } of [
  { currency: 'RUB', minimum: 10_000, payment: { method: 'card', cardToken: 'tok_visa' } },
  { currency: 'USD', minimum: 200, payment: { method: 'paypal', approvalId: 'pp_approved' } },
  { currency: 'EUR', minimum: 200, payment: { method: 'card', cardToken: 'tok_visa' } },
] as const) {
  test(`payments in ${currency} require the minimum order total`, async () => {
    const buyer = await customer();
    const belowMinimum = await product(`Below minimum in ${currency}`, 1, minimum - 1, currency);
    await setQuantity(buyer.token, belowMinimum.id, 1);
    const pending = await checkout(buyer.token);
    const path = `/orders/${pending.id}`;

    for (const body of [
      { method: 'card', cardToken: 'tok_declined' },
      { method: 'paypal', approvalId: 'pp_declined' },
    ]) {
      await expectError(await request(`${path}/pay`, 'POST', buyer.token, body), 409, 'ORDER_BELOW_PAYMENT_MINIMUM');
    }
    assert.deepEqual(await expectStatus<Order>(await request(path, 'GET', buyer.token), 200), pending);
    assert.equal((await pool.query('SELECT 1 FROM payments WHERE order_id = $1', [pending.id])).rowCount, 0);
    await expectStatus(await cancelOrder(pending.id, buyer.token), 200);
    assert.equal(await stock(belowMinimum.id), 1);

    const item = await product(`Half the minimum in ${currency}`, 2, minimum / 2, currency);
    await setQuantity(buyer.token, item.id, 2);
    const atMinimum = await checkout(buyer.token);
    assert.equal(atMinimum.totalMinorUnits, minimum);
    const paid = await expectStatus<Order>(await request(`/orders/${atMinimum.id}/pay`, 'POST', buyer.token, payment), 200);
    assert.deepEqual(paid, { ...atMinimum, paidMinorUnits: minimum, status: 'paid' });
  });
}

test('a buyer can pay in several installments and use the default amount to settle the balance', async () => {
  const buyer = await customer();
  const item = await product('Installment item', 1, 12_345);
  await setQuantity(buyer.token, item.id, 1);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}/pay`;
  const card = { method: 'card', cardToken: 'tok_visa' };
  const paypal = { method: 'paypal', approvalId: 'pp_approved' };

  for (const amountMinorUnits of [0, -1, 0.5, '1000', null, Number.MAX_SAFE_INTEGER + 1]) {
    await expectError(await request(path, 'POST', buyer.token, { ...card, amountMinorUnits }), 400, 'INVALID_INPUT');
  }
  await expectError(
    await request(path, 'POST', buyer.token, { ...card, amountMinorUnits: 12_346 }), 409, 'PAYMENT_EXCEEDS_BALANCE',
  );
  const first = await expectStatus<Order>(await request(path, 'POST', buyer.token, { ...card, amountMinorUnits: 2500 }), 200);
  assert.deepEqual(first, { ...order, paidMinorUnits: 2500 });
  await expectError(
    await request(path, 'POST', buyer.token, { ...card, cardToken: 'tok_declined', amountMinorUnits: 3500 }),
    402, 'PAYMENT_DECLINED',
  );
  const second = await expectStatus<Order>(await request(path, 'POST', buyer.token, { ...card, amountMinorUnits: 3500 }), 200);
  assert.deepEqual(second, { ...order, paidMinorUnits: 6000 });
  await expectError(
    await request(path, 'POST', buyer.token, { ...paypal, amountMinorUnits: 6346 }), 409, 'PAYMENT_EXCEEDS_BALANCE',
  );
  const paid = await expectStatus<Order>(await request(path, 'POST', buyer.token, paypal), 200);
  assert.deepEqual(paid, { ...order, status: 'paid', paidMinorUnits: 12_345 });

  const result = await pool.query<{ id: string; method: string; amount_minor_units: string; reference: string }>(
    'SELECT id, method, amount_minor_units, reference FROM payments WHERE order_id = $1 ORDER BY amount_minor_units',
    [order.id],
  );
  assert.deepEqual(result.rows.map(({ method, amount_minor_units }) => [method, amount_minor_units]), [
    ['card', '2500'], ['card', '3500'], ['paypal', '6345'],
  ]);
  assert.equal(new Set(result.rows.map(row => row.reference)).size, 3);
});

for (const complete of [false, true]) {
  test(`cancellation refunds every successful payment on a ${complete ? 'fully' : 'partially'} paid order`, async () => {
    const buyer = await customer();
    const item = await product('Mixed provider refunds', 1, 12_345, 'EUR');
    await setQuantity(buyer.token, item.id, 1);
    const order = await checkout(buyer.token);
    const path = `/orders/${order.id}/pay`;
    await expectStatus(await request(path, 'POST', buyer.token, { cardToken: 'tok_visa', amountMinorUnits: 1000 }), 200);
    const paypalAmount = complete ? 11_345 : 3000;
    const beforeCancel = await expectStatus<Order>(await request(path, 'POST', buyer.token, {
      method: 'paypal', approvalId: 'pp_approved', amountMinorUnits: paypalAmount,
    }), 200);
    assert.equal(beforeCancel.status, complete ? 'paid' : 'pending_payment');
    assert.equal(beforeCancel.paidMinorUnits, 1000 + paypalAmount);

    const reason = 'Duplicate purchase';
    const cancelled = await expectStatus<Order>(await cancelOrder(order.id, buyer.token, reason), 200);
    assert.deepEqual(cancelled, { ...order, status: 'cancelled', paidMinorUnits: 0 });
    await expectError(await cancelOrder(order.id, buyer.token), 409, 'ORDER_STATE');
    assert.equal(await stock(item.id), 1);

    const refunds = await pool.query<{ payment_id: string; refund_id: string }>(
      `SELECT p.method, p.reference AS payment_reference, r.payment_id, r.refund_id, r.amount_minor_units, r.currency, r.reference, r.reason
       FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE r.order_id = $1 ORDER BY p.method`,
      [order.id],
    );
    assert.equal(refunds.rows.length, 2);
    const [cardRefund, paypalRefund] = refunds.rows;
    assert.deepEqual(refunds.rows, [
      {
        method: 'card', payment_id: cardRefund.payment_id, refund_id: cardRefund.refund_id,
        amount_minor_units: '1000', currency: 'EUR', reason, payment_reference: `stub-${cardRefund.payment_id}`,
        reference: `card-refund-stub-${cardRefund.payment_id}-${cardRefund.refund_id}`,
      },
      {
        method: 'paypal', payment_id: paypalRefund.payment_id, refund_id: paypalRefund.refund_id,
        amount_minor_units: String(paypalAmount), currency: 'EUR', reason,
        payment_reference: `capture-pp-${paypalRefund.payment_id}`,
        reference: `paypal-refund-capture-pp-${paypalRefund.payment_id}-${paypalRefund.refund_id}`,
      },
    ]);
    const notice = await pool.query('SELECT refunded, reason FROM order_cancellation_notifications WHERE order_id = $1', [order.id]);
    assert.deepEqual(notice.rows, [{ refunded: true, reason }]);
  });
}

test('concurrent installments cannot overpay the remaining balance', async () => {
  const buyer = await customer();
  const item = await product('Concurrent installments', 1, 12_345);
  await setQuantity(buyer.token, item.id, 1);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}/pay`;
  const responses = await Promise.all([
    request(path, 'POST', buyer.token, { cardToken: 'tok_visa', amountMinorUnits: 8000 }),
    request(path, 'POST', buyer.token, { method: 'paypal', approvalId: 'pp_approved', amountMinorUnits: 8000 }),
  ]);
  responses.sort((a, b) => a.status - b.status);
  assert.deepEqual(await expectStatus<Order>(responses[0], 200), { ...order, paidMinorUnits: 8000 });
  await expectError(responses[1], 409, 'PAYMENT_EXCEEDS_BALANCE');
  const payments = await pool.query('SELECT amount_minor_units FROM payments WHERE order_id = $1', [order.id]);
  assert.deepEqual(payments.rows, [{ amount_minor_units: '8000' }]);
});

test('discounted item refunds consume payment balances in order and cancellation refunds the remainder', async () => {
  const buyer = await customer();
  const book = await product('Refundable book', 2, 1000, 'EUR');
  const pen = await product('Refundable pen', 2, 500, 'EUR');
  await setQuantity(buyer.token, book.id, 2);
  await setQuantity(buyer.token, pen.id, 2);
  const order = await checkout(buyer.token, 'SALE20');
  const path = `/orders/${order.id}/pay`;
  assert.equal(order.totalMinorUnits, 2400);
  await expectStatus(await request(path, 'POST', buyer.token, { cardToken: 'tok_visa', amountMinorUnits: 500 }), 200);
  await expectStatus(await request(path, 'POST', buyer.token, { method: 'paypal', approvalId: 'pp_approved' }), 200);

  const firstItems = [{ productId: book.id, quantity: 1 }];
  for (const token of [supportToken, buyer.token]) {
    await expectError(await refundItems(order.id, token, firstItems), 403, 'FORBIDDEN');
  }
  const first = await expectStatus<{ order: Order; refund: OrderReturn }>(await refundItems(order.id, managerToken, firstItems), 201);
  assert.equal(first.order.status, 'paid');
  assert.equal(first.order.paidMinorUnits, 1600);
  assert.equal(first.order.returnedMinorUnits, 800);
  assert.deepEqual(first.refund.items, [{ ...firstItems[0], amountMinorUnits: 800 }]);
  assert.equal(await stock(book.id), 1);
  assert.equal(await stock(pen.id), 0);

  const second = await expectStatus<{ order: Order; refund: OrderReturn }>(
    await refundItems(order.id, adminToken, [{ productId: pen.id, quantity: 2 }]), 201,
  );
  assert.equal(second.refund.amountMinorUnits, 800);
  assert.equal(second.order.returnedMinorUnits, 1600);
  assert.equal(second.order.items.find(item => item.productId === pen.id)?.returnedQuantity, 2);
  assert.equal(await stock(pen.id), 2);
  await expectError(await refundItems(order.id, adminToken, [{ productId: pen.id, quantity: 1 }]), 409, 'RETURN_QUANTITY_EXCEEDED');
  assert.deepEqual(await expectStatus<Order>(await request(`/orders/${order.id}`, 'GET', buyer.token), 200), second.order);

  const cancelled = await expectStatus<Order>(await cancelOrder(order.id, buyer.token), 200);
  assert.equal(cancelled.paidMinorUnits, 0);
  assert.equal(await stock(book.id), 2);
  assert.equal(await stock(pen.id), 2);
  await expectError(await refundItems(order.id, adminToken, firstItems), 409, 'ORDER_STATE');

  const allocations = await pool.query(
    `SELECT p.method, r.amount_minor_units FROM refunds r JOIN payments p ON p.id = r.payment_id
     WHERE r.refund_id = $1 ORDER BY p.method`, [first.refund.id],
  );
  assert.deepEqual(allocations.rows, [{ method: 'card', amount_minor_units: '500' }, { method: 'paypal', amount_minor_units: '300' }]);
  const totals = await pool.query(
    `SELECT p.method, SUM(r.amount_minor_units) AS amount, COUNT(*) AS refunds
     FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE r.order_id = $1 GROUP BY p.method ORDER BY p.method`,
    [order.id],
  );
  assert.deepEqual(totals.rows, [{ method: 'card', amount: '500', refunds: '1' }, { method: 'paypal', amount: '1900', refunds: '3' }]);
});

test('a refund cannot exceed the paid amount and concurrent requests cannot return the same unit twice', async () => {
  const buyer = await customer();
  const book = await product('Partially paid book', 1, 700, 'USD');
  const pen = await product('Partially paid pen', 1, 700, 'USD');
  await setQuantity(buyer.token, book.id, 1);
  await setQuantity(buyer.token, pen.id, 1);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}/pay`;
  const items = [{ productId: book.id, quantity: 1 }];
  await expectStatus(await request(path, 'POST', buyer.token, { cardToken: 'tok_visa', amountMinorUnits: 500 }), 200);
  await expectError(await refundItems(order.id, managerToken, items), 409, 'REFUND_EXCEEDS_PAID');
  assert.equal(await stock(book.id), 0);
  assert.equal((await pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [order.id])).rowCount, 0);
  await expectStatus(await request(path, 'POST', buyer.token, { cardToken: 'tok_visa', amountMinorUnits: 300 }), 200);

  const responses = await Promise.all([refundItems(order.id, managerToken, items), refundItems(order.id, adminToken, items)]);
  responses.sort((a, b) => a.status - b.status);
  const { order: afterReturn } = await expectStatus<{ order: Order }>(responses[0], 201);
  await expectError(responses[1], 409, 'RETURN_QUANTITY_EXCEEDED');
  assert.equal(afterReturn.status, 'pending_payment');
  assert.equal(afterReturn.paidMinorUnits, 100);
  assert.equal(afterReturn.returnedMinorUnits, 700);
  assert.equal(await stock(book.id), 1);

  const paid = await expectStatus<Order>(await request(path, 'POST', buyer.token, { cardToken: 'tok_visa' }), 200);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paidMinorUnits, 700);
});

test('rounding preserves the exact discounted total across several returns after delivery', async () => {
  const buyer = await customer();
  const first = await product('Rounding item A', 2, 101, 'EUR');
  const second = await product('Rounding item B', 1, 102, 'EUR');
  await setQuantity(buyer.token, first.id, 2);
  await setQuantity(buyer.token, second.id, 1);
  const order = await checkout(buyer.token, 'SALE20');
  assert.equal(order.totalMinorUnits, 244);
  await expectStatus(await request(`/orders/${order.id}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }), 200);
  await expectStatus(await request(`/orders/${order.id}/deliver`, 'POST', adminToken), 200);
  let totalReturned = 0;
  for (const productId of [first.id, second.id, first.id]) {
    const result = await expectStatus<{ order: Order; refund: OrderReturn }>(
      await refundItems(order.id, managerToken, [{ productId, quantity: 1 }]), 201,
    );
    totalReturned += result.refund.amountMinorUnits;
    assert.equal(result.order.status, 'delivered');
    assert.equal(result.order.paidMinorUnits, order.totalMinorUnits - totalReturned);
  }
  assert.equal(totalReturned, order.totalMinorUnits);
  assert.equal(await stock(first.id), 2);
  assert.equal(await stock(second.id), 1);
});

test('declined USD card payment can be retried, and concurrent cancellations issue one full USD refund', async () => {
  const buyer = await customer();
  const item = await product('Payment item', 5, 12_345, 'USD');
  await setQuantity(buyer.token, item.id, 2);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}`;

  await expectError(
    await request(`${path}/pay`, 'POST', buyer.token, { cardToken: 'tok_declined' }), 402, 'PAYMENT_DECLINED',
  );
  assert.deepEqual(await expectStatus<Order>(await request(path, 'GET', buyer.token), 200), order);
  assert.equal((await pool.query('SELECT 1 FROM payments WHERE order_id = $1', [order.id])).rowCount, 0);
  const paid = await expectStatus<Order>(await request(`${path}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }), 200);
  assert.equal(paid.status, 'paid');
  await expectError(await request(`${path}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }), 409, 'ORDER_STATE');
  assert.equal(await stock(item.id), 3);
  const payment = await pool.query('SELECT id, amount_minor_units, currency, method FROM payments WHERE order_id = $1', [order.id]);
  assert.equal(payment.rows.length, 1);
  const paymentId = payment.rows[0].id;
  assert.deepEqual(payment.rows, [{ id: paymentId, amount_minor_units: String(order.totalMinorUnits), currency: 'USD', method: 'card' }]);

  const reasons = ['Wrong delivery address', 'Duplicate purchase'];
  const cancellations = await Promise.all(reasons.map(reason => cancelOrder(order.id, buyer.token, reason)));
  assert.deepEqual(cancellations.map(response => response.status).sort(), [200, 409]);
  const winner = cancellations[0].status === 200 ? 0 : 1;
  const reason = reasons[winner];
  assert.deepEqual(await expectStatus<Order>(cancellations[winner], 200), { ...order, status: 'cancelled' });
  await expectError(cancellations[1 - winner], 409, 'ORDER_STATE');
  assert.equal(await stock(item.id), 5);
  const refunds = await pool.query(
    'SELECT refund_id, amount_minor_units, currency, reference, reason FROM refunds WHERE order_id = $1', [order.id],
  );
  assert.equal(refunds.rows.length, 1);
  const refundId = refunds.rows[0].refund_id;
  assert.deepEqual(refunds.rows, [{
    refund_id: refundId, amount_minor_units: String(order.totalMinorUnits), currency: 'USD',
    reference: `card-refund-stub-${paymentId}-${refundId}`, reason,
  }]);
  const notices = await pool.query(
    'SELECT customer_id, refunded, reason FROM order_cancellation_notifications WHERE order_id = $1', [order.id],
  );
  assert.deepEqual(notices.rows, [{ customer_id: buyer.user.id, refunded: true, reason }]);
});

test('a customer can pay in EUR via PayPal, retry a declined capture, and receive a EUR refund', async () => {
  const buyer = await customer();
  const other = await customer();
  const item = await product('PayPal item', 5, 12_345, 'EUR');
  await setQuantity(buyer.token, item.id, 2);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}`;
  const paypal = { method: 'paypal', approvalId: 'pp_approved' };

  await expectError(await request(`${path}/pay`, 'POST', other.token, paypal), 404, 'NOT_FOUND');
  await expectError(await request(`${path}/pay`, 'POST', adminToken, paypal), 403, 'FORBIDDEN');
  for (const body of [
    { ...paypal, method: 'unknown' },
    { method: 'paypal' },
    { ...paypal, cardToken: 'tok_visa' },
    { ...paypal, approvalId: 'bad-approval' },
  ]) {
    await expectError(await request(`${path}/pay`, 'POST', buyer.token, body), 400, 'INVALID_INPUT');
  }
  await expectError(
    await request(`${path}/pay`, 'POST', buyer.token, { ...paypal, approvalId: 'pp_declined' }), 402, 'PAYMENT_DECLINED',
  );
  assert.deepEqual(await expectStatus<Order>(await request(path, 'GET', buyer.token), 200), order);
  assert.equal((await pool.query('SELECT 1 FROM payments WHERE order_id = $1', [order.id])).rowCount, 0);

  const paid = await expectStatus<Order>(await request(`${path}/pay`, 'POST', buyer.token, paypal), 200);
  assert.deepEqual(paid, { ...order, status: 'paid', paidMinorUnits: order.totalMinorUnits });
  assert.equal(await stock(item.id), 3);
  const payment = await pool.query(
    'SELECT id, amount_minor_units, currency, method, reference FROM payments WHERE order_id = $1', [order.id],
  );
  assert.equal(payment.rows.length, 1);
  const paymentId = payment.rows[0].id;
  assert.deepEqual(payment.rows, [{
    id: paymentId,
    amount_minor_units: String(order.totalMinorUnits),
    currency: 'EUR',
    method: 'paypal',
    reference: `capture-pp-${paymentId}`,
  }]);

  const cancelled = await expectStatus<Order>(await cancelOrder(order.id, buyer.token, 'Ordered by mistake'), 200);
  assert.deepEqual(cancelled, { ...order, status: 'cancelled' });
  assert.equal(await stock(item.id), 5);
  const refunds = await pool.query(
    'SELECT refund_id, amount_minor_units, currency, reference, reason FROM refunds WHERE order_id = $1', [order.id],
  );
  assert.equal(refunds.rows.length, 1);
  const refundId = refunds.rows[0].refund_id;
  assert.deepEqual(refunds.rows, [{
    refund_id: refundId,
    amount_minor_units: String(order.totalMinorUnits),
    currency: 'EUR',
    reference: `paypal-refund-capture-pp-${paymentId}-${refundId}`,
    reason: 'Ordered by mistake',
  }]);
});

test('the PayPal adapter forwards the currency, exact minor units, and refund reason', async () => {
  const adapter = new PayPalAdapter({
    async createCheckout(checkout) {
      assert.deepEqual(checkout, { invoiceNumber: 'payment', purchaseTotal: { currencyCode: 'EUR', minorUnits: 123 } });
      return { checkoutId: 'checkout' };
    },
    async captureCheckout(checkoutId, payer) {
      assert.equal(checkoutId, 'checkout');
      assert.deepEqual(payer, { approvalId: 'approval' });
      return { status: 'COMPLETED', captureId: 'capture' };
    },
    async refundCapture(captureId, input) {
      assert.equal(captureId, 'capture');
      assert.deepEqual(input, {
        amount: { currencyCode: 'EUR', minorUnits: 123 }, noteToPayer: 'Ordered by mistake', requestId: 'return',
      });
      return { refundId: 'refund' };
    },
  });

  const reference = await adapter.capture({ paymentId: 'payment', approvalId: 'approval', currency: 'EUR', amountMinorUnits: 123 });
  assert.equal(reference, 'capture');
  assert.equal(await adapter.refund({
    refundId: 'return', paymentReference: reference, currency: 'EUR', amountMinorUnits: 123, reason: 'Ordered by mistake',
  }), 'refund');
});

test('concurrent card and PayPal requests can only record one payment', async () => {
  const buyer = await customer();
  const item = await product('Mixed payment race item', 1);
  await setQuantity(buyer.token, item.id, 1);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}/pay`;
  const [card, paypal] = await Promise.all([
    request(path, 'POST', buyer.token, { method: 'card', cardToken: 'tok_visa' }),
    request(path, 'POST', buyer.token, { method: 'paypal', approvalId: 'pp_approved' }),
  ]);
  assert.deepEqual([card.status, paypal.status].sort(), [200, 409]);
  const cardPaid = card.status === 200;
  assert.equal((await expectStatus<Order>(cardPaid ? card : paypal, 200)).status, 'paid');
  await expectError(cardPaid ? paypal : card, 409, 'ORDER_STATE');
  const payments = await pool.query('SELECT method FROM payments WHERE order_id = $1', [order.id]);
  assert.deepEqual(payments.rows, [{ method: cardPaid ? 'card' : 'paypal' }]);
});

test('migrating an existing database preserves amounts and assigns RUB and the card method to old payments', async () => {
  const legacySchema = `${schema}_legacy`;
  const legacyPool = database(requiredEnv('DATABASE_URL'), legacySchema);
  const orderId = randomUUID();
  const productId = randomUUID();
  const adminId = randomUUID();
  try {
    await legacyPool.query(`
      CREATE SCHEMA "${legacySchema}";
      CREATE TABLE schema_migrations (version integer PRIMARY KEY);
      INSERT INTO schema_migrations (version) VALUES (1);
      CREATE TABLE users (id uuid PRIMARY KEY, role text NOT NULL CHECK (role IN ('customer', 'admin')));
      CREATE TABLE orders (
        id uuid PRIMARY KEY,
        total_kopecks bigint NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        status text NOT NULL CHECK (status IN ('pending_payment', 'paid', 'cancelled'))
      );
      CREATE TABLE products (id uuid PRIMARY KEY, price_kopecks integer NOT NULL);
      CREATE TABLE order_items (
        order_id uuid PRIMARY KEY REFERENCES orders(id),
        quantity integer NOT NULL DEFAULT 1,
        unit_price_kopecks integer NOT NULL
      );
      CREATE TABLE payments (
        order_id uuid PRIMARY KEY,
        amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 0 AND 9007199254740991),
        reference text NOT NULL UNIQUE
      );
    `);
    await legacyPool.query("INSERT INTO users (id, role) VALUES ($1, 'admin')", [adminId]);
    await legacyPool.query('INSERT INTO products (id, price_kopecks) VALUES ($1, 1200)', [productId]);
    await legacyPool.query("INSERT INTO orders (id, total_kopecks, status) VALUES ($1, 1200, 'paid')", [orderId]);
    await legacyPool.query('INSERT INTO order_items (order_id, unit_price_kopecks) VALUES ($1, 1200)', [orderId]);
    await legacyPool.query('INSERT INTO payments (order_id, amount_kopecks, reference) VALUES ($1, $2, $3)', [
      orderId, 1200, `stub-${orderId}`,
    ]);

    await migrate(legacyPool, legacySchema);
    await migrate(legacyPool, legacySchema);
    const result = await legacyPool.query(
      'SELECT id, amount_minor_units, currency, method, reference FROM payments WHERE order_id = $1', [orderId],
    );
    assert.deepEqual(result.rows, [{
      id: orderId, amount_minor_units: '1200', currency: 'RUB', method: 'card', reference: `stub-${orderId}`,
    }]);
    const stored = await legacyPool.query(
      `SELECT status, subtotal_minor_units, discount_minor_units, total_minor_units, paid_minor_units, promo_code, currency, assembly_started
       FROM orders WHERE id = $1`, [orderId],
    );
    assert.deepEqual(stored.rows, [{
      status: 'paid',
      subtotal_minor_units: '1200',
      discount_minor_units: '0',
      total_minor_units: '1200',
      paid_minor_units: '1200',
      promo_code: null,
      currency: 'RUB',
      assembly_started: false,
    }]);
    const products = await legacyPool.query('SELECT price_minor_units, currency FROM products WHERE id = $1', [productId]);
    assert.deepEqual(products.rows, [{ price_minor_units: 1200, currency: 'RUB' }]);
    const items = await legacyPool.query('SELECT unit_price_minor_units FROM order_items WHERE order_id = $1', [orderId]);
    assert.deepEqual(items.rows, [{ unit_price_minor_units: 1200 }]);
    const users = await legacyPool.query('SELECT role, region FROM users WHERE id = $1', [adminId]);
    assert.deepEqual(users.rows, [{ role: 'admin', region: null }]);
    await legacyPool.query("UPDATE orders SET status = 'delivered' WHERE id = $1", [orderId]);
  } finally {
    try {
      await legacyPool.query(`DROP SCHEMA IF EXISTS "${legacySchema}" CASCADE`);
    } finally {
      await legacyPool.end();
    }
  }
});

test('migration links an existing refund to its original payment and preserves both records', async () => {
  const legacySchema = `${schema}_refund`;
  const legacyPool = database(requiredEnv('DATABASE_URL'), legacySchema);
  const orderId = randomUUID();
  try {
    await legacyPool.query(`
      CREATE SCHEMA "${legacySchema}";
      CREATE TABLE schema_migrations (version integer PRIMARY KEY);
      INSERT INTO schema_migrations SELECT generate_series(1, 7);
      CREATE TABLE users (id uuid PRIMARY KEY);
      CREATE TABLE orders (
        id uuid PRIMARY KEY, status text NOT NULL, total_minor_units bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE order_items (order_id uuid PRIMARY KEY REFERENCES orders(id), quantity integer NOT NULL);
      CREATE TABLE payments (
        order_id uuid PRIMARY KEY, amount_minor_units bigint NOT NULL, currency text NOT NULL,
        method text NOT NULL, reference text NOT NULL UNIQUE
      );
      CREATE TABLE refunds (
        order_id uuid PRIMARY KEY REFERENCES payments(order_id), amount_minor_units bigint NOT NULL,
        currency text NOT NULL, reference text NOT NULL UNIQUE, reason text
      );
    `);
    await legacyPool.query("INSERT INTO orders (id, status, total_minor_units) VALUES ($1, 'cancelled', 12345)", [orderId]);
    await legacyPool.query("INSERT INTO payments VALUES ($1, 12345, 'EUR', 'paypal', 'original-capture')", [orderId]);
    await legacyPool.query("INSERT INTO refunds VALUES ($1, 12345, 'EUR', 'original-refund', 'Buyer request')", [orderId]);

    await migrate(legacyPool, legacySchema);
    const result = await legacyPool.query(
      `SELECT p.id, p.reference AS payment_reference, o.paid_minor_units,
              r.amount_minor_units, r.currency, r.reference, r.reason
       FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = r.order_id WHERE o.id = $1`,
      [orderId],
    );
    assert.deepEqual(result.rows, [{
      id: orderId, payment_reference: 'original-capture', paid_minor_units: '0',
      amount_minor_units: '12345', currency: 'EUR', reference: 'original-refund', reason: 'Buyer request',
    }]);
  } finally {
    try {
      await legacyPool.query(`DROP SCHEMA IF EXISTS "${legacySchema}" CASCADE`);
    } finally {
      await legacyPool.end();
    }
  }
});

test('cancelling an unpaid order restores stock once and notifies the buyer without a refund', async () => {
  const buyer = await customer();
  const item = await product('Cancellation item', 5);
  await setQuantity(buyer.token, item.id, 2);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}`;
  for (const body of [undefined, {}, { reason: 123 }, { reason: ' \t ' }]) {
    await expectError(await request(`${path}/cancel`, 'POST', buyer.token, body), 400, 'INVALID_INPUT');
  }
  assert.deepEqual(await expectStatus<Order>(await request(path, 'GET', buyer.token), 200), order);
  assert.equal(await stock(item.id), 3);
  const cancelled = await expectStatus<Order>(await cancelOrder(order.id, buyer.token, '  Changed my mind  '), 200);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(await stock(item.id), 5);
  await expectError(await cancelOrder(order.id, buyer.token), 409, 'ORDER_STATE');
  await expectError(await request(`${path}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }), 409, 'ORDER_STATE');
  await expectError(await request(`${path}/deliver`, 'POST', adminToken), 409, 'ORDER_STATE');
  await expectError(await request(`${path}/start-assembly`, 'POST', adminToken), 409, 'ORDER_STATE');
  assert.equal(await stock(item.id), 5);
  assert.equal((await pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [order.id])).rowCount, 0);
  const notices = await pool.query(
    'SELECT customer_id, refunded, reason FROM order_cancellation_notifications WHERE order_id = $1', [order.id],
  );
  assert.deepEqual(notices.rows, [{ customer_id: buyer.user.id, refunded: false, reason: 'Changed my mind' }]);
});

for (const status of ['pending_payment', 'paid'] as const) {
  test(`starting assembly blocks buyer and administrator cancellation of a ${status} order`, async () => {
    const buyer = await customer();
    const item = await product(`Assembly item for ${status}`, 5);
    await setQuantity(buyer.token, item.id, 2);
    const order = await checkout(buyer.token);
    const path = `/orders/${order.id}`;
    assert.equal(order.assemblyStarted, false);
    if (status === 'paid') {
      await expectStatus(await request(`${path}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }), 200);
    }

    await expectError(await request(`${path}/start-assembly`, 'POST', buyer.token), 403, 'FORBIDDEN');
    const assembling = await expectStatus<Order>(await request(`${path}/start-assembly`, 'POST', adminToken), 200);
    assert.deepEqual(assembling, {
      ...order, status, paidMinorUnits: status === 'paid' ? order.totalMinorUnits : 0, assemblyStarted: true,
    });
    await expectError(await cancelOrder(order.id, buyer.token), 409, 'ORDER_STATE');
    await expectError(await cancelOrder(order.id, adminToken), 409, 'ORDER_STATE');
    assert.deepEqual(await expectStatus<Order>(await request(path, 'GET', buyer.token), 200), assembling);
    assert.equal(await stock(item.id), 3);
    assert.equal((await pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [order.id])).rowCount, 0);
    assert.equal((await pool.query('SELECT 1 FROM order_cancellation_notifications WHERE order_id = $1', [order.id])).rowCount, 0);
  });
}

test('only one of starting assembly and cancelling a paid order can succeed', async () => {
  const buyer = await customer();
  const item = await product('Assembly race item', 1);
  await setQuantity(buyer.token, item.id, 1);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}`;
  await expectStatus(await request(`${path}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }), 200);

  const [assembly, cancellation] = await Promise.all([
    request(`${path}/start-assembly`, 'POST', adminToken),
    cancelOrder(order.id, buyer.token),
  ]);
  assert.deepEqual([assembly.status, cancellation.status].sort(), [200, 409]);
  const assembling = assembly.status === 200;
  const result = await expectStatus<Order>(assembling ? assembly : cancellation, 200);
  await expectError(assembling ? cancellation : assembly, 409, 'ORDER_STATE');
  assert.deepEqual(result, {
    ...order, status: assembling ? 'paid' : 'cancelled', paidMinorUnits: assembling ? order.totalMinorUnits : 0,
    assemblyStarted: assembling,
  });
  assert.equal(await stock(item.id), assembling ? 0 : 1);
  assert.equal((await pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [order.id])).rowCount, assembling ? 0 : 1);
});

test('only an administrator can mark a paid order delivered, after which cancellation is refused', async () => {
  const buyer = await customer();
  const item = await product('Delivery item', 5);
  await setQuantity(buyer.token, item.id, 2);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}`;

  await expectError(await request(`${path}/deliver`, 'POST', adminToken), 409, 'ORDER_STATE');
  await expectStatus(await request(`${path}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }), 200);
  await expectError(await request(`${path}/deliver`, 'POST', buyer.token), 403, 'FORBIDDEN');
  const delivered = await expectStatus<Order>(await request(`${path}/deliver`, 'POST', adminToken), 200);
  assert.deepEqual(delivered, { ...order, status: 'delivered', paidMinorUnits: order.totalMinorUnits });
  await expectError(await cancelOrder(order.id, buyer.token), 409, 'ORDER_STATE');
  await expectError(await cancelOrder(order.id, adminToken), 409, 'ORDER_STATE');
  await expectError(await request(`${path}/start-assembly`, 'POST', adminToken), 409, 'ORDER_STATE');
  assert.deepEqual(await expectStatus<Order>(await request(path, 'GET', buyer.token), 200), delivered);
  assert.equal(await stock(item.id), 3);
  assert.equal((await pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [order.id])).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM order_cancellation_notifications WHERE order_id = $1', [order.id])).rowCount, 0);
});

test('concurrent checkouts do not oversell the last item', async () => {
  const first = await customer();
  const second = await customer();
  const item = await product('Last item', 1);
  await setQuantity(first.token, item.id, 1);
  await setQuantity(second.token, item.id, 1);
  const responses = await Promise.all([submitOrder(first.token), submitOrder(second.token)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  const loser = responses[0].status === 409 ? first : second;
  for (const response of responses) {
    if (response.status === 201) await expectStatus(response, 201);
    else await expectError(response, 409, 'INSUFFICIENT_STOCK');
  }
  assert.equal(await stock(item.id), 0);
  const cart = await expectStatus<Cart>(await request('/cart', 'GET', loser.token), 200);
  assert.equal(cart[0].quantity, 1);
});

test('concurrent requests cannot check out the same cart twice', async () => {
  const buyer = await customer();
  const item = await product('Single cart item', 2);
  await setQuantity(buyer.token, item.id, 1);
  const responses = await Promise.all([submitOrder(buyer.token), submitOrder(buyer.token)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
  for (const response of responses) {
    if (response.status === 201) await expectStatus(response, 201);
    else await expectError(response, 409, 'EMPTY_CART');
  }
  assert.equal(await stock(item.id), 1);
  assert.equal((await expectStatus<Order[]>(await request('/orders', 'GET', buyer.token), 200)).length, 1);
});

test('concurrent payment and cancellation refund only if payment commits first', async () => {
  const buyer = await customer();
  const item = await product('Payment race item', 1);
  await setQuantity(buyer.token, item.id, 1);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}`;
  const [pay, cancel] = await Promise.all([
    request(`${path}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }),
    cancelOrder(order.id, buyer.token),
  ]);
  const finalOrder = await expectStatus<Order>(cancel, 200);
  assert.equal(finalOrder.status, 'cancelled');
  const paid = pay.status === 200;
  if (paid) assert.equal((await expectStatus<Order>(pay, 200)).status, 'paid');
  else await expectError(pay, 409, 'ORDER_STATE');
  assert.equal(await stock(item.id), 1);
  assert.equal((await pool.query('SELECT 1 FROM payments WHERE order_id = $1', [order.id])).rowCount, paid ? 1 : 0);
  assert.equal((await pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [order.id])).rowCount, paid ? 1 : 0);
});

test('concurrent delivery and cancellation of a paid order are mutually exclusive', async () => {
  const buyer = await customer();
  const item = await product('Delivery race item', 1);
  await setQuantity(buyer.token, item.id, 1);
  const order = await checkout(buyer.token);
  const path = `/orders/${order.id}`;
  await expectStatus(await request(`${path}/pay`, 'POST', buyer.token, { cardToken: 'tok_visa' }), 200);

  const [delivery, cancel] = await Promise.all([
    request(`${path}/deliver`, 'POST', adminToken),
    cancelOrder(order.id, buyer.token),
  ]);
  assert.deepEqual([delivery.status, cancel.status].sort(), [200, 409]);
  const delivered = delivery.status === 200;
  const finalOrder = await expectStatus<Order>(delivered ? delivery : cancel, 200);
  await expectError(delivered ? cancel : delivery, 409, 'ORDER_STATE');
  assert.equal(finalOrder.status, delivered ? 'delivered' : 'cancelled');
  assert.equal(await stock(item.id), delivered ? 0 : 1);
  assert.equal((await pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [order.id])).rowCount, delivered ? 0 : 1);
});
