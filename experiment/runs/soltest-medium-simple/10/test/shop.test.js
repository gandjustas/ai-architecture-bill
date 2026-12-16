import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import pg from 'pg';
import { createApp } from '../dist/app.js';
import { initializeDatabase } from '../dist/db.js';

const run = promisify(execFile);
const password = 'example-password';
const approved = { cardNumber: '4242424242424242' };
const declined = { cardNumber: '4000000000000002' };
const cancellationReason = 'Заказ больше не нужен';
const deliveryAddress = { region: 'north', address: 'Example Street 1' };
const schema = `shop_test_${randomBytes(8).toString('hex')}`;
let controlPool;
let pool;
let server;
let baseUrl;
let schemaUrl;
let admin;

async function request(method, path, status, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(baseUrl + path, { method, headers, body: JSON.stringify(body) });
  const data = response.status === 204 ? undefined : await response.json();
  if (status !== undefined) assert.equal(response.status, status, JSON.stringify(data));
  return { status: response.status, data };
}

async function register(email, extra = {}) {
  const { data } = await request('POST', '/auth/register', 201, { body: { email, password, region: 'north', ...extra } });
  return data;
}

async function login(email) {
  const { data } = await request('POST', '/auth/login', 200, { body: { email, password } });
  assert.match(data.token, /^[a-f0-9]{64}$/);
  return data;
}

async function setRole(role, email, region = 'north') {
  await run(process.execPath, ['dist/server.js', 'set-role', role, email, region], {
    env: { ...process.env, DATABASE_URL: schemaUrl }
  });
}

async function addProduct(name, priceMinor, stock, currency) {
  const { data } = await request('POST', '/products', 201, {
    token: admin.token, body: currency ? { name, priceMinor, currency, stock } : { name, priceKopecks: priceMinor, stock }
  });
  return data;
}

function rubRefund(provider, amountMinor) {
  return { provider, currency: 'RUB', amountMinor, amountKopecks: amountMinor, reason: cancellationReason };
}

function cancelOrder(path, status, token, reason = cancellationReason) {
  return request('POST', path + '/cancel', status, { token, body: { reason } });
}

async function stockOf(id) {
  const { data } = await request('GET', '/products', 200);
  return data.find((product) => product.id === id).stock;
}

async function setQuantity(token, productId, quantity) {
  const { data } = await request('PUT', `/cart/items/${productId}`, 200, { token, body: { quantity } });
  assert.deepEqual(data, { productId, quantity });
}

function checkout(token, status, body) {
  return request('POST', '/orders', status, { token, body: { deliveryAddress, ...body } });
}

async function checkoutOne(token, productId, body) {
  await setQuantity(token, productId, 1);
  const { data } = await checkout(token, 201, body);
  return data;
}

async function cancellationNotices(orderId) {
  const { rows } = await pool.query(
    'SELECT recipient, message FROM cancellation_notifications WHERE order_id = $1', [orderId]
  );
  return rows;
}

before(async () => {
  const { DATABASE_URL, PORT } = process.env;
  assert.ok(DATABASE_URL, 'DATABASE_URL is required');
  const port = Number(PORT);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Valid PORT is required');
  controlPool = new pg.Pool({ connectionString: DATABASE_URL });
  await controlPool.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(DATABASE_URL);
  url.searchParams.set('options', `-c search_path=${schema}`);
  schemaUrl = url.toString();
  pool = new pg.Pool({ connectionString: schemaUrl });
  await initializeDatabase(pool);
  server = createApp(pool).listen(port, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${port}`;

  await register('admin@example.test');
  await run(process.execPath, ['dist/server.js', 'set-admin', 'admin@example.test'], {
    env: { ...process.env, DATABASE_URL: schemaUrl }
  });
  admin = await login('admin@example.test');
  assert.equal(admin.user.role, 'admin');
});

after(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  try {
    await pool?.end();
    await controlPool?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  } finally {
    await controlPool?.end();
  }
});

test('registration, login, role checks and public catalog', async () => {
  const email = 'buyer@example.test';
  const user = await register(' Buyer@Example.Test ', { role: 'admin', region: ' North ' });
  assert.deepEqual(user, { id: user.id, email, role: 'customer', region: 'north' });
  await request('POST', '/auth/register', 409, { body: { email, password, region: 'north' } });
  await request('POST', '/auth/register', 400, { body: { email, password: 'short', region: 'north' } });
  await request('POST', '/auth/register', 400, { body: { email: 'no-region@example.test', password } });
  await request('POST', '/auth/login', 401, { body: { email, password: 'wrong-password' } });
  const session = await login(email);
  assert.deepEqual(session.user, user);
  await request('GET', '/cart', 401);
  await request('GET', '/orders', 401, { token: '0'.repeat(64) });
  await request('GET', '/cart', 403, { token: admin.token });
  await request('POST', '/products', 403, { token: session.token });
  await request('POST', '/products', 400, {
    token: admin.token, body: { name: 'Invalid price', priceKopecks: 1.15, stock: 5 }
  });
  const product = await addProduct('Coffee', 49990, 5);
  assert.deepEqual(product, {
    id: product.id, name: 'Coffee', currency: 'RUB', priceMinor: 49990, priceKopecks: 49990, stock: 5
  });
  const { data } = await request('GET', '/products', 200);
  assert.deepEqual(data.find(({ id }) => id === product.id), product);
});

test('cart, checkout, payment and order visibility', async () => {
  await register('checkout@example.test');
  await register('other@example.test');
  const { token, user } = await login('checkout@example.test');
  const other = await login('other@example.test');
  const tea = await addProduct('Tea', 12345, 7);
  const cup = await addProduct('Cup', 655, 5);
  const spare = await addProduct('Spare', 100, 1);
  await checkout(token, 409);
  await request('PUT', '/cart/items/999999', 404, { token, body: { quantity: 1 } });
  await request('PUT', `/cart/items/${tea.id}`, 400, { token, body: { quantity: 0 } });
  await setQuantity(token, tea.id, 1);
  await setQuantity(token, tea.id, 2);
  await setQuantity(token, cup.id, 3);
  await setQuantity(token, spare.id, 1);
  await request('DELETE', `/cart/items/${spare.id}`, 204, { token });
  const { data: cart } = await request('GET', '/cart', 200, { token });
  assert.deepEqual(cart, [
    { productId: tea.id, name: tea.name, currency: 'RUB', priceMinor: 12345, priceKopecks: 12345, stock: 7, quantity: 2 },
    { productId: cup.id, name: cup.name, currency: 'RUB', priceMinor: 655, priceKopecks: 655, stock: 5, quantity: 3 }
  ]);
  assert.deepEqual((await request('GET', '/cart', 200, { token: other.token })).data, []);
  assert.equal(await stockOf(tea.id), 7);

  const { data: order } = await checkout(token, 201);
  assert.equal(order.status, 'pending');
  assert.equal(order.userId, user.id);
  assert.equal(order.totalKopecks, 26655);
  assert.equal(order.totalMinor, 26655);
  assert.equal(order.currency, 'RUB');
  assert.deepEqual(order.items, cart.map(({ stock, ...item }) => ({ ...item, returnedQuantity: 0 })));
  assert.deepEqual((await request('GET', '/cart', 200, { token })).data, []);
  assert.equal(await stockOf(tea.id), 5);
  assert.equal(await stockOf(cup.id), 2);
  assert.equal(await stockOf(spare.id), 1);
  assert.deepEqual((await request('GET', '/orders', 200, { token })).data, [order]);
  assert.deepEqual((await request('GET', '/orders', 200, { token: other.token })).data, []);
  const path = `/orders/${order.id}`;
  for (const action of ['', '/pay', '/cancel']) {
    await request(action ? 'POST' : 'GET', path + action, 404, { token: other.token, body: action ? approved : undefined });
  }
  assert.deepEqual((await request('GET', path, 200, { token: admin.token })).data, order);
  await request('POST', path + '/pay', 400, { token, body: { cardNumber: '123' } });
  await request('POST', path + '/pay', 402, { token, body: { method: 'card', ...declined } });
  assert.equal((await request('GET', path, 200, { token })).data.status, 'pending');
  const { data: paid } = await request('POST', path + '/pay', 200, { token, body: approved });
  assert.deepEqual(paid, { ...order, status: 'paid', paidMinor: order.totalMinor, remainingMinor: 0 });
  await request('POST', path + '/pay', 409, { token, body: approved });
  assert.equal(await stockOf(tea.id), 5);
  await setQuantity(other.token, spare.id, 1);
  const { data: otherOrder } = await checkout(other.token, 201);
  const { data: allOrders } = await request('GET', '/orders', 200, { token: admin.token });
  assert.ok(allOrders.some(({ id, userId }) => id === paid.id && userId === user.id));
  assert.ok(allOrders.some(({ id, userId }) => id === otherOrder.id && userId === other.user.id));
  assert.deepEqual((await request('GET', '/orders', 200, { token })).data, [paid]);
});

test('insufficient stock preserves the cart and cancellation restores stock once', async () => {
  await register('cancel@example.test');
  const { token } = await login('cancel@example.test');
  const first = await addProduct('First', 10, 5);
  const second = await addProduct('Second', 20, 1);
  await setQuantity(token, first.id, 2);
  await setQuantity(token, second.id, 2);
  await checkout(token, 409);
  assert.equal(await stockOf(first.id), 5);
  assert.equal(await stockOf(second.id), 1);
  assert.equal((await request('GET', '/cart', 200, { token })).data.length, 2);
  assert.deepEqual((await request('GET', '/orders', 200, { token })).data, []);
  await setQuantity(token, second.id, 1);
  const { data: order } = await checkout(token, 201);
  assert.equal(await stockOf(first.id), 3);
  assert.equal(await stockOf(second.id), 0);

  const path = `/orders/${order.id}`;
  const { data: cancelled } = await cancelOrder(path, 200, token);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.refund, undefined);
  assert.deepEqual(await cancellationNotices(order.id), [
    { recipient: 'cancel@example.test', message: `Заказ №${order.id} отменён. Причина: ${cancellationReason}` }
  ]);
  await request('POST', path + '/cancel', 409, { token });
  await request('POST', path + '/pay', 409, { token, body: approved });
  assert.equal(await stockOf(first.id), 5);
  assert.equal(await stockOf(second.id), 1);
  assert.deepEqual((await request('GET', '/orders', 200, { token })).data, [cancelled]);
});

test('concurrent checkout cannot oversell and cancellation refunds only a completed charge', async () => {
  await register('race1@example.test');
  await register('race2@example.test');
  const first = await login('race1@example.test');
  const second = await login('race2@example.test');
  const product = await addProduct('Last item', 10100, 1);
  await Promise.all([setQuantity(first.token, product.id, 1), setQuantity(second.token, product.id, 1)]);
  const checkouts = await Promise.all([
    checkout(first.token),
    checkout(second.token)
  ]);
  assert.deepEqual(checkouts.map(({ status }) => status).sort(), [201, 409]);
  assert.equal(await stockOf(product.id), 0);

  const order = checkouts.find(({ status }) => status === 201).data;
  const token = order.userId === first.user.id ? first.token : second.token;
  const path = `/orders/${order.id}`;
  const results = await Promise.all([
    request('POST', path + '/pay', undefined, { token, body: approved }),
    cancelOrder(path, undefined, token)
  ]);
  assert.equal(results[1].status, 200);
  assert.ok([200, 409].includes(results[0].status));
  const { data: cancelled } = await request('GET', path, 200, { token });
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.refund, results[0].status === 200 ? rubRefund('card', product.priceMinor) : undefined);
  assert.equal(await stockOf(product.id), 1);
});

test('PayPal uses an order-specific checkout and requires buyer approval before capture', async () => {
  await register('paypal@example.test');
  await register('other-paypal@example.test');
  const { token } = await login('paypal@example.test');
  const other = await login('other-paypal@example.test');
  const product = await addProduct('PayPal item', 15075, 4);
  const order = await checkoutOne(token, product.id);
  const second = await checkoutOne(token, product.id);
  const path = `/orders/${order.id}`;
  const secondPath = `/orders/${second.id}`;
  const selection = { method: 'paypal', amountKopecks: 1 };

  await request('POST', path + '/pay', 400, { token, body: { method: 'unknown' } });
  await request('POST', path + '/pay', 404, { token: other.token, body: selection });
  const { data: checkout } = await request('POST', path + '/pay', 200, { token, body: selection });
  assert.match(checkout.paypalOrderId, /^[0-9a-f]{32}$/);
  assert.equal(checkout.status, 'CREATED');
  assert.equal(checkout.amountKopecks, order.totalKopecks);
  assert.deepEqual((await request('POST', path + '/pay', 200, { token, body: selection })).data, checkout);
  const body = { paypalOrderId: checkout.paypalOrderId };

  await request('POST', path + '/pay/paypal/capture', 409, { token, body });
  await request('POST', path + '/pay/paypal/approve', 404, { token: other.token, body });
  await request('POST', path + '/pay/paypal/capture', 404, { token: other.token, body });
  await request('POST', secondPath + '/pay/paypal/approve', 404, { token, body });
  await request('POST', path + '/pay/paypal/capture', 400, { token, body: {} });

  const { data: approvedCheckout } = await request('POST', path + '/pay/paypal/approve', 200, { token, body });
  assert.deepEqual(approvedCheckout, { ...body, status: 'APPROVED' });
  assert.equal((await request('GET', path, 200, { token })).data.status, 'pending');
  await request('POST', secondPath + '/pay/paypal/capture', 409, { token, body });
  const { data: paid } = await request('POST', path + '/pay/paypal/capture', 200, { token, body });
  assert.deepEqual(paid, { ...order, status: 'paid', paidMinor: order.totalMinor, remainingMinor: 0 });
  await request('POST', path + '/pay/paypal/capture', 409, { token, body });
  await request('POST', path + '/pay', 409, { token, body: approved });
  assert.equal(await stockOf(product.id), 2);
  const { data: cancelled } = await cancelOrder(path, 200, token);
  const refund = rubRefund('paypal', order.totalMinor);
  assert.deepEqual(cancelled, { ...paid, status: 'cancelled', refund, refunds: [refund] });
  await request('POST', path + '/cancel', 409, { token });
  assert.deepEqual(await cancellationNotices(order.id), [
    { recipient: 'paypal@example.test', message: `Заказ №${order.id} отменён. Оплата возвращена. Причина: ${cancellationReason}` }
  ]);

  const { data: secondCheckout } = await request('POST', secondPath + '/pay', 200, { token, body: selection });
  const secondBody = { paypalOrderId: secondCheckout.paypalOrderId };
  await request('POST', secondPath + '/pay/paypal/approve', 200, { token, body: secondBody });
  await cancelOrder(secondPath, 200, token);
  await request('POST', secondPath + '/pay/paypal/capture', 409, { token, body: secondBody });
  assert.equal(await stockOf(product.id), 4);
});

test('concurrent PayPal capture and card charge cannot both succeed and cancellation uses the actual payment', async () => {
  await register('paypal-race@example.test');
  const { token } = await login('paypal-race@example.test');
  const product = await addProduct('Payment race item', 10300, 1);
  const order = await checkoutOne(token, product.id);
  const path = `/orders/${order.id}`;
  const { data } = await request('POST', path + '/pay', 200, { token, body: { method: 'paypal' } });
  const body = { paypalOrderId: data.paypalOrderId };
  await request('POST', path + '/pay/paypal/approve', 200, { token, body });

  const results = await Promise.all([
    request('POST', path + '/pay/paypal/capture', undefined, { token, body }),
    request('POST', path + '/pay', undefined, { token, body: { method: 'card', ...approved } }),
    cancelOrder(path, undefined, token)
  ]);
  assert.equal(results[2].status, 200);
  assert.equal(results.slice(0, 2).some(({ status }) => status !== 200 && status !== 409), false);
  assert.ok(results.slice(0, 2).filter(({ status }) => status === 200).length <= 1);
  const { data: cancelled } = await request('GET', path, 200, { token });
  assert.equal(cancelled.status, 'cancelled');
  const [paypal, card] = results;
  const provider = paypal.status === 200 ? 'paypal' : card.status === 200 ? 'card' : undefined;
  assert.deepEqual(cancelled.refund, provider ? rubRefund(provider, product.priceMinor) : undefined);
  assert.equal(await stockOf(product.id), 1);
});

test('paid card order can be cancelled once even if PayPal was approved for it', async () => {
  const email = 'card-refund@example.test';
  await register(email);
  const { token } = await login(email);
  const product = await addProduct('Refundable item', 11285, 1);
  const order = await checkoutOne(token, product.id);
  const path = `/orders/${order.id}`;
  const { data: checkout } = await request('POST', path + '/pay', 200, { token, body: { method: 'paypal' } });
  await request('POST', path + '/pay/paypal/approve', 200, { token, body: { paypalOrderId: checkout.paypalOrderId } });
  const { data: paid } = await request('POST', path + '/pay', 200, { token, body: approved });

  const cancel = () => cancelOrder(path, undefined, token);
  const results = await Promise.all([cancel(), cancel()]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
  const { data: cancelled } = await request('GET', path, 200, { token });
  const refund = rubRefund('card', product.priceMinor);
  assert.deepEqual(cancelled, { ...paid, status: 'cancelled', refund, refunds: [refund] });
  assert.equal(await stockOf(product.id), 1);
  assert.deepEqual(await cancellationNotices(order.id), [
    { recipient: email, message: `Заказ №${order.id} отменён. Оплата возвращена. Причина: ${cancellationReason}` }
  ]);
});

test('only admins can mark orders delivered and a delivered order cannot be cancelled', async () => {
  const email = 'delivery@example.test';
  await register(email);
  const { token } = await login(email);
  const product = await addProduct('Delivered item', 10250, 2);
  const order = await checkoutOne(token, product.id);
  const path = `/orders/${order.id}`;
  await request('POST', path + '/deliver', 403, { token });
  await request('POST', path + '/deliver', 409, { token: admin.token });
  const { data: paid } = await request('POST', path + '/pay', 200, { token, body: approved });
  const { data: delivered } = await request('POST', path + '/deliver', 200, { token: admin.token });
  assert.deepEqual(delivered, { ...paid, status: 'delivered' });
  await request('POST', path + '/cancel', 409, { token });
  await request('POST', path + '/cancel', 409, { token: admin.token });
  assert.deepEqual((await request('GET', path, 200, { token })).data, delivered);
  assert.deepEqual(await cancellationNotices(order.id), []);
  assert.equal(await stockOf(product.id), 1);

  const second = await checkoutOne(token, product.id);
  const secondPath = `/orders/${second.id}`;
  await request('POST', secondPath + '/pay', 200, { token, body: approved });
  const [delivery, cancellation] = await Promise.all([
    request('POST', secondPath + '/deliver', undefined, { token: admin.token }),
    cancelOrder(secondPath, undefined, token)
  ]);
  assert.deepEqual([delivery.status, cancellation.status].sort(), [200, 409]);
  const state = (await request('GET', secondPath, 200, { token })).data;
  assert.equal(state.status, delivery.status === 200 ? 'delivered' : 'cancelled');
  assert.deepEqual(state.refund, cancellation.status === 200 ? rubRefund('card', product.priceMinor) : undefined);
  assert.equal(await stockOf(product.id), cancellation.status === 200 ? 1 : 0);
});

test('checkout rejects a mixed-currency cart and stores one currency for a same-currency order', async () => {
  await register('currencies@example.test');
  const { token } = await login('currencies@example.test');
  const product = await addProduct('USD item', 150, 5, 'USD');
  const second = await addProduct('Other USD item', 101, 2, 'USD');
  const euro = await addProduct('EUR item', 150, 2, 'EUR');
  const catalog = (await request('GET', '/products', 200)).data;
  assert.deepEqual(catalog.find(({ id }) => id === product.id), {
    id: product.id, name: product.name, priceMinor: 150, currency: 'USD', stock: 5
  });
  await request('POST', '/products', 400, {
    token: admin.token, body: { name: 'Invalid currency', priceMinor: 150, currency: 'GBP', stock: 1 }
  });
  await request('POST', '/products', 400, {
    token: admin.token, body: { name: 'Invalid USD price', priceKopecks: 150, currency: 'USD', stock: 1 }
  });
  await setQuantity(token, product.id, 2);
  await setQuantity(token, euro.id, 1);
  const { data: cart } = await request('GET', '/cart', 200, { token });
  assert.deepEqual(cart.map(({ currency }) => currency), ['USD', 'EUR']);
  await checkout(token, 409);
  assert.deepEqual((await request('GET', '/cart', 200, { token })).data, cart);
  assert.deepEqual((await request('GET', '/orders', 200, { token })).data, []);
  assert.equal(await stockOf(product.id), 5);
  assert.equal(await stockOf(euro.id), 2);

  await request('DELETE', `/cart/items/${euro.id}`, 204, { token });
  await setQuantity(token, second.id, 1);
  const { data: order } = await checkout(token, 201);
  assert.equal(order.currency, 'USD');
  assert.equal(order.totalMinor, 401);
  assert.equal(order.totalKopecks, undefined);
  assert.deepEqual(order.items.map(({ currency, priceMinor }) => ({ currency, priceMinor })), [
    { currency: 'USD', priceMinor: 150 }, { currency: 'USD', priceMinor: 101 }
  ]);
  const path = `/orders/${order.id}`;
  const { data: paid } = await request('POST', path + '/pay', 200, {
    token, body: { ...approved, currency: 'RUB' }
  });
  assert.equal(paid.currency, 'USD');
  const { rows } = await pool.query('SELECT currency, amount_minor FROM card_payments WHERE order_id = $1', [order.id]);
  assert.deepEqual(rows, [{ currency: 'USD', amount_minor: '401' }]);
  const { data: cancelled } = await cancelOrder(path, 200, token);
  assert.deepEqual(cancelled.refund, { provider: 'card', currency: 'USD', amountMinor: 401, reason: cancellationReason });
  assert.equal(await stockOf(product.id), 5);
});

test('PayPal checkout, capture and refund use the EUR order amount', async () => {
  await register('paypal-eur@example.test');
  const { token } = await login('paypal-eur@example.test');
  const product = await addProduct('Euro item', 309, 1, 'EUR');
  const order = await checkoutOne(token, product.id);
  const path = `/orders/${order.id}`;
  const { data: checkout } = await request('POST', path + '/pay', 200, {
    token, body: { method: 'paypal', currency: 'USD' }
  });
  assert.deepEqual(checkout, {
    paypalOrderId: checkout.paypalOrderId, currency: 'EUR', amountMinor: 309, status: 'CREATED'
  });
  const body = { paypalOrderId: checkout.paypalOrderId };
  await request('POST', path + '/pay/paypal/approve', 200, { token, body });
  const { data: paid } = await request('POST', path + '/pay/paypal/capture', 200, { token, body });
  assert.equal(paid.currency, 'EUR');
  const { rows } = await pool.query('SELECT currency, amount_minor, status FROM paypal_orders WHERE order_id = $1', [order.id]);
  assert.deepEqual(rows, [{ currency: 'EUR', amount_minor: '309', status: 'COMPLETED' }]);
  const { data: cancelled } = await cancelOrder(path, 200, token);
  assert.deepEqual(cancelled.refund, { provider: 'paypal', currency: 'EUR', amountMinor: 309, reason: cancellationReason });
  assert.equal(await stockOf(product.id), 1);
});

test('customers see their own orders and staff can read and cancel orders only in their delivery region', async () => {
  const firstEmail = 'first-order-owner@example.test';
  const secondEmail = 'second-order-owner@example.test';
  const managerEmail = 'manager@example.test';
  await register(firstEmail, { region: 'south' });
  await register(secondEmail);
  assert.equal((await register(managerEmail, { role: 'manager', region: 'south' })).role, 'customer');
  await setRole('manager', managerEmail, ' North ');
  const first = await login(firstEmail);
  const second = await login(secondEmail);
  const manager = await login(managerEmail);
  assert.equal(manager.user.role, 'manager');
  assert.equal(manager.user.region, 'north');
  const product = await addProduct('Managed item', 12000, 3);
  await setQuantity(first.token, product.id, 1);
  await request('POST', '/orders', 400, { token: first.token });
  await checkout(first.token, 400, { deliveryAddress: { region: 'north' } });
  await checkout(first.token, 400, { deliveryAddress: { address: 'Example Street 1' } });
  assert.equal(await stockOf(product.id), 3);
  const { data: order } = await checkout(first.token, 201, {
    deliveryAddress: { region: ' North ', address: ' Example Street 1 ' }, deliveryRegion: 'south'
  });
  const southOrder = await checkoutOne(first.token, product.id, {
    deliveryAddress: { region: 'south', address: 'Example Street 2' }
  });
  const otherOrder = await checkoutOne(second.token, product.id);
  const path = `/orders/${order.id}`;
  const southPath = `/orders/${southOrder.id}`;
  const otherPath = `/orders/${otherOrder.id}`;

  assert.equal(first.user.region, 'south');
  assert.equal(order.deliveryRegion, 'north');
  assert.deepEqual(order.deliveryAddress, deliveryAddress);
  assert.deepEqual((await request('GET', '/orders', 200, { token: first.token })).data, [southOrder, order]);
  assert.deepEqual((await request('GET', southPath, 200, { token: first.token })).data, southOrder);
  await request('GET', otherPath, 404, { token: first.token });
  await request('POST', otherPath + '/cancel', 404, { token: first.token });
  const orderIds = [order.id, otherOrder.id, southOrder.id];
  for (const token of [manager.token, admin.token]) {
    const { data: orders } = await request('GET', '/orders', 200, { token });
    assert.deepEqual(orders.filter(({ id }) => orderIds.includes(id)), [otherOrder, order]);
    assert.deepEqual((await request('GET', path, 200, { token })).data, order);
    await request('GET', southPath, 404, { token });
    await cancelOrder(southPath, 404, token);
  }
  await request('POST', southPath + '/start-assembly', 404, { token: admin.token });
  await request('POST', southPath + '/deliver', 404, { token: admin.token });
  await request('POST', path + '/deliver', 403, { token: manager.token });
  await request('GET', '/payments', 403, { token: manager.token });

  await request('POST', path + '/pay', 200, { token: first.token, body: approved });
  const { data: refunded } = await cancelOrder(path, 200, manager.token);
  assert.deepEqual(refunded.refund, rubRefund('card', 12000));
  const { data: cancelled } = await cancelOrder(otherPath, 200, admin.token);
  assert.deepEqual(cancelled, { ...otherOrder, status: 'cancelled', remainingMinor: 0 });
  assert.equal(await stockOf(product.id), 2);
  assert.deepEqual(await cancellationNotices(otherOrder.id), [
    { recipient: secondEmail, message: `Заказ №${otherOrder.id} отменён. Причина: ${cancellationReason}` }
  ]);
  assert.deepEqual(await cancellationNotices(southOrder.id), []);
});

test('support and admins see payments for their delivery region, and support cannot issue refunds', async () => {
  const supportEmail = 'support@example.test';
  const buyerEmail = 'supported-buyer@example.test';
  assert.equal((await register(supportEmail, { role: 'support' })).role, 'customer');
  await register(buyerEmail);
  const support = await login(supportEmail);
  const buyer = await login(buyerEmail);
  const product = await addProduct('Supported item', 345, 3, 'EUR');
  const ownOrder = await checkoutOne(support.token, product.id);
  const otherOrder = await checkoutOne(buyer.token, product.id);
  const southOrder = await checkoutOne(buyer.token, product.id, {
    deliveryAddress: { region: 'south', address: 'Example Street 2' }
  });
  const ownPath = `/orders/${ownOrder.id}`;
  const otherPath = `/orders/${otherOrder.id}`;
  await request('POST', ownPath + '/pay', 200, { token: support.token, body: approved });
  await request('POST', `/orders/${southOrder.id}/pay`, 200, { token: buyer.token, body: approved });
  const { data: checkout } = await request('POST', otherPath + '/pay', 200, {
    token: buyer.token, body: { method: 'paypal' }
  });
  await setRole('support', supportEmail);
  assert.equal((await login(supportEmail)).user.role, 'support');

  await request('GET', '/payments', 401);
  await request('GET', '/payments', 403, { token: buyer.token });
  await request('GET', '/orders', 403, { token: support.token });
  await request('GET', ownPath, 403, { token: support.token });
  await request('POST', ownPath + '/cancel', 403, { token: support.token });
  await request('POST', otherPath + '/cancel', 403, { token: support.token });
  await request('POST', otherPath + '/pay/paypal/capture', 403, {
    token: support.token, body: { paypalOrderId: checkout.paypalOrderId }
  });
  assert.equal(await stockOf(product.id), 0);

  const paymentRows = async (token = support.token) => {
    const { data } = await request('GET', '/payments', 200, { token });
    return data.filter(({ orderId }) => [ownOrder.id, otherOrder.id, southOrder.id].includes(orderId));
  };
  const payment = { orderId: otherOrder.id, provider: 'paypal', amountMinor: 345, currency: 'EUR', status: 'CREATED' };
  const card = { orderId: ownOrder.id, provider: 'card', amountMinor: 345, currency: 'EUR', status: 'COMPLETED' };
  assert.deepEqual(await paymentRows(), [payment, card]);
  assert.deepEqual(await paymentRows(admin.token), [payment, card]);
  const approval = { token: buyer.token, body: { paypalOrderId: checkout.paypalOrderId } };
  await request('POST', otherPath + '/pay/paypal/approve', 200, approval);
  await request('POST', otherPath + '/pay/paypal/capture', 200, approval);
  await request('POST', otherPath + '/cancel', 403, { token: support.token });
  assert.deepEqual(await paymentRows(), [{ ...payment, status: 'COMPLETED' }, card]);
  const reason = 'Покупатель попросил отменить заказ';
  const { data: cancelled } = await cancelOrder(otherPath, 200, admin.token, `  ${reason}  `);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.refund, { provider: 'paypal', amountMinor: 345, currency: 'EUR', reason });
  assert.deepEqual(await paymentRows(), [{ ...payment, status: 'REFUNDED' }, card]);
  assert.equal(await stockOf(product.id), 1);
  assert.deepEqual(await cancellationNotices(otherOrder.id), [
    { recipient: buyerEmail, message: `Заказ №${otherOrder.id} отменён. Оплата возвращена. Причина: ${reason}` }
  ]);
  await setRole('support', supportEmail, 'south');
  assert.deepEqual(await paymentRows(), [{ ...card, orderId: southOrder.id }]);
});

for (const [currency, minimum] of [['RUB', 10000], ['USD', 200], ['EUR', 200]]) {
  test(`card and PayPal enforce the minimum order total in ${currency}`, async () => {
    const email = `minimum-${currency.toLowerCase()}@example.test`;
    await register(email);
    const { token } = await login(email);
    const cheap = await addProduct(`Below minimum in ${currency}`, minimum - 1, 1, currency);
    const order = await checkoutOne(token, cheap.id);
    const path = `/orders/${order.id}`;
    assert.equal(order.totalMinor, minimum - 1);
    const amountMinor = minimum * 2;
    for (const body of [{ ...approved, amountMinor }, { method: 'paypal', amountMinor }]) {
      const { data } = await request('POST', path + '/pay', 409, { token, body });
      assert.equal(data.error, `Order total must be at least ${minimum / 100} ${currency}`);
    }
    const { data: payments } = await request('GET', '/payments', 200, { token: admin.token });
    assert.equal(payments.some(({ orderId }) => orderId === order.id), false);
    assert.deepEqual((await request('GET', path, 200, { token })).data, order);
    await cancelOrder(path, 200, token);
    assert.equal(await stockOf(cheap.id), 1);

    const product = await addProduct(`Half the minimum in ${currency}`, minimum / 2, 4, currency);
    await setQuantity(token, product.id, 2);
    const { data: cardOrder } = await checkout(token, 201);
    assert.equal(cardOrder.totalMinor, minimum);
    const { data: cardPaid } = await request('POST', `/orders/${cardOrder.id}/pay`, 200, {
      token, body: approved
    });
    assert.equal(cardPaid.status, 'paid');

    await setQuantity(token, product.id, 2);
    const { data: paypalOrder } = await checkout(token, 201);
    const paypalPath = `/orders/${paypalOrder.id}/pay`;
    const { data: paypalCheckout } = await request('POST', paypalPath, 200, { token, body: { method: 'paypal' } });
    assert.equal(paypalCheckout.amountMinor, minimum);
    assert.equal(paypalCheckout.currency, currency);
    const confirmation = { token, body: { paypalOrderId: paypalCheckout.paypalOrderId } };
    await request('POST', paypalPath + '/paypal/approve', 200, confirmation);
    const { data: paypalPaid } = await request('POST', paypalPath + '/paypal/capture', 200, confirmation);
    assert.equal(paypalPaid.status, 'paid');
  });
}

test('PayPal cannot capture an existing approved checkout below the minimum', async () => {
  await register('legacy-paypal-minimum@example.test');
  const { token } = await login('legacy-paypal-minimum@example.test');
  const product = await addProduct('Legacy PayPal item', 199, 1, 'USD');
  const order = await checkoutOne(token, product.id);
  const paypalOrderId = 'a'.repeat(32);
  await pool.query(
    `INSERT INTO paypal_orders (order_id, paypal_order_id, amount_minor, currency, status)
     VALUES ($1, $2, $3, $4, 'APPROVED')`,
    [order.id, paypalOrderId, order.totalMinor, order.currency]
  );
  const path = `/orders/${order.id}`;
  const { data } = await request('POST', path + '/pay/paypal/capture', 409, { token, body: { paypalOrderId } });
  assert.equal(data.error, 'Order total must be at least 2 USD');
  assert.deepEqual((await request('GET', path, 200, { token })).data, order);
  const { rows } = await pool.query('SELECT status FROM paypal_orders WHERE order_id = $1', [order.id]);
  assert.deepEqual(rows, [{ status: 'APPROVED' }]);
});

test('assembly blocks cancellation of pending and paid orders for both buyers and admins', async () => {
  const email = 'assembly@example.test';
  await register(email);
  const { token } = await login(email);
  const product = await addProduct('Assembly item', 10000, 2);
  const pending = await checkoutOne(token, product.id);
  const paid = await checkoutOne(token, product.id);
  const pendingPath = `/orders/${pending.id}`;
  const paidPath = `/orders/${paid.id}`;
  const { data: paidOrder } = await request('POST', paidPath + '/pay', 200, { token, body: approved });

  for (const [order, path] of [[pending, pendingPath], [paidOrder, paidPath]]) {
    assert.equal(order.assemblyStarted, false);
    await request('POST', path + '/start-assembly', 403, { token });
    const { data: started } = await request('POST', path + '/start-assembly', 200, { token: admin.token });
    assert.deepEqual(started, { ...order, assemblyStarted: true });
    for (const actor of [token, admin.token]) {
      const { data } = await cancelOrder(path, 409, actor);
      assert.equal(data.error, 'Order assembly has already started');
    }
    assert.deepEqual((await request('GET', path, 200, { token })).data, started);
    assert.deepEqual(await cancellationNotices(order.id), []);
  }
  assert.equal(await stockOf(product.id), 0);

  const { data: nowPaid } = await request('POST', pendingPath + '/pay', 200, { token, body: approved });
  assert.equal(nowPaid.assemblyStarted, true);
  await cancelOrder(pendingPath, 409, token);
  const { data: delivered } = await request('POST', paidPath + '/deliver', 200, { token: admin.token });
  assert.equal(delivered.status, 'delivered');
  await request('POST', paidPath + '/start-assembly', 409, { token: admin.token });
});

test('a cancellation reason is required and assembly and cancellation cannot both succeed', async () => {
  const email = 'assembly-race@example.test';
  await register(email);
  const { token } = await login(email);
  const product = await addProduct('Assembly race item', 10000, 1);
  const order = await checkoutOne(token, product.id);
  const path = `/orders/${order.id}`;
  const { data: paid } = await request('POST', path + '/pay', 200, { token, body: approved });

  for (const body of [undefined, { reason: '   ' }, { reason: 17 }]) {
    await request('POST', path + '/cancel', 400, { token, body });
  }
  assert.deepEqual((await request('GET', path, 200, { token })).data, paid);
  assert.deepEqual(await cancellationNotices(order.id), []);
  assert.equal(await stockOf(product.id), 0);

  const [assembly, cancellation] = await Promise.all([
    request('POST', path + '/start-assembly', undefined, { token: admin.token }),
    cancelOrder(path, undefined, token)
  ]);
  assert.deepEqual([assembly.status, cancellation.status].sort(), [200, 409]);
  const { data: current } = await request('GET', path, 200, { token });
  if (assembly.status === 200) {
    assert.deepEqual(current, { ...paid, assemblyStarted: true });
    assert.equal(await stockOf(product.id), 0);
    assert.deepEqual(await cancellationNotices(order.id), []);
  } else {
    const refund = rubRefund('card', product.priceMinor);
    assert.deepEqual(current, { ...paid, status: 'cancelled', refund, refunds: [refund] });
    assert.equal(await stockOf(product.id), 1);
    assert.deepEqual(await cancellationNotices(order.id), [
      { recipient: email, message: `Заказ №${order.id} отменён. Оплата возвращена. Причина: ${cancellationReason}` }
    ]);
    await request('POST', path + '/start-assembly', 409, { token: admin.token });
  }
});

test('checkout uses the highest discount and applies the volume threshold only above 5000 RUB', async () => {
  const email = 'discounts@example.test';
  await register(email);
  const { token } = await login(email);
  const cases = [
    { currency: 'RUB', price: 250000, quantity: 2, discount: 0 },
    { currency: 'RUB', price: 100001, quantity: 5, discount: 50001 },
    { currency: 'RUB', price: 600000, quantity: 1, code: 'SALE20', discount: 120000 },
    { currency: 'RUB', price: 600000, quantity: 1, code: 'UNKNOWN', discount: 60000 },
    { currency: 'USD', price: 600000, quantity: 1, discount: 0 },
    { currency: 'EUR', price: 600000, quantity: 1, code: 'SALE20', discount: 120000 }
  ];
  for (const { currency, price, quantity, code, discount } of cases) {
    const product = await addProduct('Discount item', price, quantity, currency);
    await setQuantity(token, product.id, quantity);
    const { data: order } = await checkout(token, 201, { promoCode: code });
    const subtotal = price * quantity;
    assert.equal(order.subtotalMinor, subtotal);
    assert.equal(order.discountMinor, discount);
    assert.equal(order.totalMinor, subtotal - discount);
    assert.equal(order.promoCode, code === 'SALE20' ? code : null);
    assert.equal(order.items[0].priceMinor, price);
    assert.equal(order.items[0].quantity, quantity);
    assert.deepEqual((await request('GET', `/orders/${order.id}`, 200, { token })).data, order);
  }
});

test('card and PayPal charge and refund the discounted total', async () => {
  const email = 'discount-payments@example.test';
  await register(email);
  const { token } = await login(email);
  const rub = await addProduct('Volume discount', 510000, 1, 'RUB');
  const usd = await addProduct('Promo discount', 250, 1, 'USD');
  const cardOrder = await checkoutOne(token, rub.id);
  const paypalOrder = await checkoutOne(token, usd.id, { promoCode: 'SALE20' });
  const cardPath = `/orders/${cardOrder.id}`;
  const paypalPath = `/orders/${paypalOrder.id}`;
  assert.equal(cardOrder.totalKopecks, 459000);
  assert.equal(paypalOrder.totalMinor, 200);

  await request('POST', cardPath + '/pay', 200, { token, body: approved });
  const { data: checkout } = await request('POST', paypalPath + '/pay', 200, { token, body: { method: 'paypal' } });
  assert.equal(checkout.amountMinor, 200);
  const confirmation = { token, body: { paypalOrderId: checkout.paypalOrderId } };
  await request('POST', paypalPath + '/pay/paypal/approve', 200, confirmation);
  await request('POST', paypalPath + '/pay/paypal/capture', 200, confirmation);
  const { data: payments } = await request('GET', '/payments', 200, { token: admin.token });
  assert.deepEqual(payments.find(({ orderId }) => orderId === cardOrder.id), {
    orderId: cardOrder.id, provider: 'card', currency: 'RUB', amountMinor: 459000, status: 'COMPLETED'
  });
  assert.deepEqual(payments.find(({ orderId }) => orderId === paypalOrder.id), {
    orderId: paypalOrder.id, provider: 'paypal', currency: 'USD', amountMinor: 200, status: 'COMPLETED'
  });
  const { data: cardCancelled } = await cancelOrder(cardPath, 200, token);
  const { data: paypalCancelled } = await cancelOrder(paypalPath, 200, token);
  assert.deepEqual(cardCancelled.refund, rubRefund('card', 459000));
  assert.deepEqual(paypalCancelled.refund, {
    provider: 'paypal', currency: 'USD', amountMinor: 200, reason: cancellationReason
  });
});

test('discount can bring an order below the minimum payment amount', async () => {
  const email = 'discount-minimum@example.test';
  await register(email);
  const { token } = await login(email);
  const product = await addProduct('Discount below minimum', 12499, 1, 'RUB');
  const order = await checkoutOne(token, product.id, { promoCode: 'SALE20' });
  assert.equal(order.subtotalMinor, 12499);
  assert.equal(order.totalMinor, 9999);
  const path = `/orders/${order.id}`;
  await request('POST', path + '/pay', 409, { token, body: approved });
  await request('POST', path + '/pay', 409, { token, body: { method: 'paypal' } });
  assert.deepEqual((await request('GET', path, 200, { token })).data, order);
  const { data: cancelled } = await cancelOrder(path, 200, token);
  assert.equal(cancelled.refund, undefined);
});

test('card and PayPal installments settle the discounted total, and omitting the amount pays the balance', async () => {
  const email = 'installments@example.test';
  await register(email);
  const { token } = await login(email);
  const product = await addProduct('Installment item', 1000, 1, 'EUR');
  const order = await checkoutOne(token, product.id, { promoCode: 'SALE20' });
  const path = `/orders/${order.id}`;
  assert.equal(order.totalMinor, 800);
  assert.equal(order.paidMinor, 0);
  assert.equal(order.remainingMinor, 800);
  for (const amountMinor of [0, -1, 0.5, '100', null]) {
    await request('POST', path + '/pay', 400, { token, body: { ...approved, amountMinor } });
  }
  await request('POST', path + '/pay', 402, { token, body: { ...declined, amountMinor: 125 } });
  const { data: first } = await request('POST', path + '/pay', 200, { token, body: { ...approved, amountMinor: 125 } });
  assert.deepEqual(first, { ...order, paidMinor: 125, remainingMinor: 675 });
  await request('POST', path + '/pay', 409, { token, body: { ...approved, amountMinor: 676 } });
  await request('POST', path + '/pay', 409, { token, body: { method: 'paypal', amountMinor: 676 } });
  await request('POST', path + '/deliver', 409, { token: admin.token });

  const { data: checkout } = await request('POST', path + '/pay', 200, {
    token, body: { method: 'paypal', amountMinor: 300 }
  });
  assert.equal(checkout.amountMinor, 300);
  const confirmation = { token, body: { paypalOrderId: checkout.paypalOrderId } };
  await request('POST', path + '/pay/paypal/approve', 200, confirmation);
  assert.deepEqual((await request('GET', path, 200, { token })).data, first);
  const { data: second } = await request('POST', path + '/pay/paypal/capture', 200, confirmation);
  assert.deepEqual(second, { ...order, paidMinor: 425, remainingMinor: 375 });
  await request('POST', path + '/pay/paypal/capture', 409, confirmation);

  const { data: paid } = await request('POST', path + '/pay', 200, { token, body: approved });
  assert.deepEqual(paid, { ...order, status: 'paid', paidMinor: 800, remainingMinor: 0 });
  await request('POST', path + '/pay', 409, { token, body: { ...approved, amountMinor: 1 } });
  const { data: cancelled } = await cancelOrder(path, 200, token);
  assert.deepEqual(cancelled.refunds.toSorted((a, b) => a.amountMinor - b.amountMinor), [
    { provider: 'card', amountMinor: 125, currency: 'EUR', reason: cancellationReason },
    { provider: 'paypal', amountMinor: 300, currency: 'EUR', reason: cancellationReason },
    { provider: 'card', amountMinor: 375, currency: 'EUR', reason: cancellationReason }
  ]);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(await stockOf(product.id), 1);
});

test('cancelling an underpaid order refunds each capture and leaves uncaptured PayPal payments alone', async () => {
  const email = 'installment-refunds@example.test';
  await register(email);
  const { token } = await login(email);
  const product = await addProduct('Underpaid item', 20000, 1);
  const order = await checkoutOne(token, product.id);
  const path = `/orders/${order.id}`;
  await request('POST', path + '/pay', 200, { token, body: { ...approved, amountMinor: 2000 } });
  const paypal = { token, body: { method: 'paypal', amountMinor: 3000 } };
  const { data: first } = await request('POST', path + '/pay', 200, paypal);
  const { data: retry } = await request('POST', path + '/pay', 200, paypal);
  assert.equal(retry.paypalOrderId, first.paypalOrderId);
  const firstConfirmation = { token, body: { paypalOrderId: first.paypalOrderId } };
  await request('POST', path + '/pay/paypal/approve', 200, firstConfirmation);
  await request('POST', path + '/pay/paypal/capture', 200, firstConfirmation);
  const { data: second } = await request('POST', path + '/pay', 200, paypal);
  assert.notEqual(second.paypalOrderId, first.paypalOrderId);
  const secondConfirmation = { token, body: { paypalOrderId: second.paypalOrderId } };
  await request('POST', path + '/pay/paypal/approve', 200, secondConfirmation);
  await request('POST', path + '/pay/paypal/capture', 200, secondConfirmation);
  const { data: open } = await request('POST', path + '/pay', 200, paypal);
  const openConfirmation = { token, body: { paypalOrderId: open.paypalOrderId } };
  await request('POST', path + '/pay/paypal/approve', 200, openConfirmation);
  const { data: pending } = await request('GET', path, 200, { token });
  assert.deepEqual(pending, { ...order, paidMinor: 8000, remainingMinor: 12000 });

  const { data: cancelled } = await cancelOrder(path, 200, admin.token);
  assert.deepEqual(cancelled, {
    ...pending, status: 'cancelled', remainingMinor: 0,
    refunds: [rubRefund('card', 2000), rubRefund('paypal', 3000), rubRefund('paypal', 3000)]
  });
  await cancelOrder(path, 409, token);
  await request('POST', path + '/pay/paypal/capture', 409, openConfirmation);
  const { data: payments } = await request('GET', '/payments', 200, { token: admin.token });
  assert.deepEqual(payments.filter(({ orderId }) => orderId === order.id).map(({ status }) => status).sort(), [
    'APPROVED', 'REFUNDED', 'REFUNDED', 'REFUNDED'
  ]);
  assert.equal(await stockOf(product.id), 1);
  assert.deepEqual(await cancellationNotices(order.id), [
    { recipient: email, message: `Заказ №${order.id} отменён. Оплата возвращена. Причина: ${cancellationReason}` }
  ]);
});

test('concurrent card charge and PayPal capture cannot overpay a still-pending order', async () => {
  const email = 'installment-race@example.test';
  await register(email);
  const { token } = await login(email);
  const product = await addProduct('Concurrent installment item', 30000, 1);
  const order = await checkoutOne(token, product.id);
  const path = `/orders/${order.id}`;
  const { data: checkout } = await request('POST', path + '/pay', 200, {
    token, body: { method: 'paypal', amountMinor: 20000 }
  });
  const confirmation = { token, body: { paypalOrderId: checkout.paypalOrderId } };
  await request('POST', path + '/pay/paypal/approve', 200, confirmation);
  const [card, paypal] = await Promise.all([
    request('POST', path + '/pay', undefined, { token, body: { ...approved, amountMinor: 15000 } }),
    request('POST', path + '/pay/paypal/capture', undefined, confirmation)
  ]);
  assert.deepEqual([card.status, paypal.status].sort(), [200, 409]);
  const { data: pending } = await request('GET', path, 200, { token });
  const collected = card.status === 200 ? 15000 : 20000;
  assert.deepEqual(pending, { ...order, paidMinor: collected, remainingMinor: 30000 - collected });
  const { data: paid } = await request('POST', path + '/pay', 200, { token, body: approved });
  assert.deepEqual(paid, { ...order, status: 'paid', paidMinor: 30000, remainingMinor: 0 });
});

test('regional staff can refund delivered items with their share of the discount across card and PayPal', async () => {
  const buyerEmail = 'item-refund@example.test';
  const managerEmail = 'item-refund-manager@example.test';
  await register(buyerEmail);
  await register(managerEmail);
  await setRole('manager', managerEmail, 'south');
  const buyer = await login(buyerEmail);
  const manager = await login(managerEmail);
  const firstProduct = await addProduct('Refundable units', 101, 3, 'EUR');
  const secondProduct = await addProduct('Other refundable item', 303, 1, 'EUR');
  await setQuantity(buyer.token, firstProduct.id, 3);
  await setQuantity(buyer.token, secondProduct.id, 1);
  const { data: order } = await checkout(buyer.token, 201, { promoCode: 'SALE20' });
  assert.equal(order.totalMinor, 485);
  const path = `/orders/${order.id}`;
  await request('POST', path + '/pay', 200, { token: buyer.token, body: { ...approved, amountMinor: 100 } });
  const { data: paypal } = await request('POST', path + '/pay', 200, { token: buyer.token, body: { method: 'paypal' } });
  const confirmation = { token: buyer.token, body: { paypalOrderId: paypal.paypalOrderId } };
  await request('POST', path + '/pay/paypal/approve', 200, confirmation);
  await request('POST', path + '/pay/paypal/capture', 200, confirmation);
  await request('POST', path + '/deliver', 200, { token: admin.token });

  const reason = 'Item returned';
  const twoUnits = { items: [{ productId: firstProduct.id, quantity: 2 }], reason };
  await request('POST', path + '/refunds', 403, { token: buyer.token, body: twoUnits });
  await request('POST', path + '/refunds', 404, { token: manager.token, body: twoUnits });
  await setRole('manager', managerEmail, 'north');
  const { data: partial } = await request('POST', path + '/refunds', 200, { token: manager.token, body: twoUnits });
  assert.equal(partial.status, 'delivered');
  assert.equal(partial.items[0].returnedQuantity, 2);
  assert.deepEqual(partial.refunds, [
    { provider: 'card', amountMinor: 100, currency: 'EUR', reason },
    { provider: 'paypal', amountMinor: 62, currency: 'EUR', reason }
  ]);
  assert.equal(await stockOf(firstProduct.id), 2);
  assert.equal(await stockOf(secondProduct.id), 0);
  const { data: payments } = await request('GET', '/payments', 200, { token: admin.token });
  assert.deepEqual(payments.filter(({ orderId }) => orderId === order.id).map(({ status }) => status), [
    'REFUNDED', 'PARTIALLY_REFUNDED'
  ]);
  await request('POST', path + '/refunds', 409, { token: manager.token, body: twoUnits });

  const oneUnit = { items: [{ productId: firstProduct.id, quantity: 1 }] };
  const attempts = await Promise.all([
    request('POST', path + '/refunds', undefined, { token: admin.token, body: oneUnit }),
    request('POST', path + '/refunds', undefined, { token: manager.token, body: oneUnit })
  ]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
  const { data: final } = await request('POST', path + '/refunds', 200, {
    token: admin.token, body: { items: [{ productId: secondProduct.id, quantity: 1 }] }
  });
  assert.equal(final.status, 'delivered');
  assert.deepEqual(final.items.map(({ returnedQuantity }) => returnedQuantity), [3, 1]);
  assert.deepEqual(final.refunds.map(({ amountMinor }) => amountMinor), [100, 62, 81, 242]);
  assert.equal(await stockOf(firstProduct.id), 3);
  assert.equal(await stockOf(secondProduct.id), 1);
});

test('returns cannot exceed collected funds and cancellation refunds and restocks only the remainder', async () => {
  const email = 'underpaid-item-refund@example.test';
  await register(email);
  const { token } = await login(email);
  const product = await addProduct('Underpaid refund item', 15000, 2);
  await setQuantity(token, product.id, 2);
  const { data: order } = await checkout(token, 201);
  const path = `/orders/${order.id}`;
  const refund = (status) => request('POST', path + '/refunds', status, {
    token: admin.token, body: { items: [{ productId: product.id, quantity: 1 }] }
  });
  await request('POST', path + '/pay', 200, { token, body: { ...approved, amountMinor: 10000 } });
  await refund(409);
  assert.equal(await stockOf(product.id), 0);
  await request('POST', path + '/pay', 200, { token, body: { ...approved, amountMinor: 7000 } });
  const { data: partial } = await refund(200);
  assert.equal(partial.status, 'pending');
  assert.equal(partial.remainingMinor, 13000);
  assert.deepEqual(partial.refunds.map(({ amountMinor }) => amountMinor).sort((a, b) => a - b), [5000, 10000]);
  await refund(409);
  assert.equal(await stockOf(product.id), 1);
  const { data: cancelled } = await cancelOrder(path, 200, token);
  assert.deepEqual(cancelled.refunds.map(({ amountMinor }) => amountMinor).sort((a, b) => a - b), [2000, 5000, 10000]);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(await stockOf(product.id), 2);
  await refund(409);
});
