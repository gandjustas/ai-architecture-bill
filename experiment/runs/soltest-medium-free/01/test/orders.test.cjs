const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { promisify } = require('node:util');
const { after, before, test } = require('node:test');
const { Pool } = require('pg');
const { createApp } = require('../dist/app');
const { createPool } = require('../dist/db');
const { migrate } = require('../dist/migrate');

const schema = `orders_test_${randomUUID().replaceAll('-', '')}`;
const password = 'test-password';
const runFile = promisify(execFile);
let rootPool;
let pool;
let server;
let baseUrl;
let buyer;
let otherBuyer;
let admin;

async function request(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: JSON.stringify(body) });
  return { status: res.status, data: res.status === 204 ? undefined : await res.json() };
}

async function register(email, extra = {}) {
  return request('POST', '/auth/register', { body: { email, password, ...extra } });
}

async function login(email) {
  const result = await request('POST', '/auth/login', { body: { email, password } });
  assert.equal(result.status, 200);
  return result.data;
}

async function createProduct(name, priceCents, stock) {
  const result = await request('POST', '/products', { token: admin.token, body: { name, priceCents, stock } });
  assert.equal(result.status, 201);
  return result.data;
}

async function setQuantity(token, productId, quantity) {
  const result = await request('PUT', `/cart/items/${productId}`, { token, body: { quantity } });
  assert.equal(result.status, 204);
}

async function stockOf(productId) {
  const catalog = await request('GET', '/products');
  assert.equal(catalog.status, 200);
  return catalog.data.find(product => product.id === productId).stock;
}

before(async () => {
  const port = Number(process.env.PORT);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'PORT is required');
  rootPool = createPool();
  await rootPool.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(process.env.DATABASE_URL);
  url.searchParams.set('options', `-c search_path=${schema}`);
  pool = new Pool({ connectionString: url.toString() });
  await migrate(pool);

  server = createApp(pool).listen(port, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${port}`;

  const registration = await register('Buyer@Example.test', { role: 'admin' });
  assert.equal(registration.status, 201);
  assert.equal(registration.data.role, 'customer');
  assert.equal(registration.data.email, 'buyer@example.test');
  assert.equal((await register('other@example.test')).status, 201);
  assert.equal((await register('admin@example.test')).status, 201);
  await runFile(process.execPath, ['dist/grant-admin.js', 'admin@example.test'], {
    env: { ...process.env, DATABASE_URL: url.toString() },
  });
  buyer = await login('BUYER@example.test');
  otherBuyer = await login('other@example.test');
  admin = await login('admin@example.test');
});

after(async () => {
  if (server?.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await pool?.end();
  if (rootPool) {
    try {
      await rootPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await rootPool.end();
    }
  }
});

test('registration, authentication and catalog permissions', async () => {
  assert.equal(buyer.user.role, 'customer');
  assert.equal(admin.user.role, 'admin');
  assert.equal((await register('buyer@example.test')).status, 409);
  assert.equal((await request('POST', '/auth/login', {
    body: { email: 'buyer@example.test', password: 'wrong-password' },
  })).status, 401);
  assert.equal((await request('GET', '/orders')).status, 401);
  assert.equal((await request('GET', '/cart', { token: '0'.repeat(64) })).status, 401);
  assert.equal((await request('GET', '/cart', { token: admin.token })).status, 403);
  assert.equal((await request('POST', '/products', {
    token: buyer.token, body: { name: 'Tea', priceCents: 15999, stock: 5 },
  })).status, 403);
  assert.equal((await request('POST', '/products', {
    token: admin.token, body: { name: 'Tea', priceCents: 159.99, stock: 5 },
  })).status, 400);
  const product = await createProduct('Tea', 15999, 5);
  assert.ok((await request('GET', '/products')).data.some(item => item.id === product.id && item.priceCents === 15999));
});

test('cart changes, checkout, order visibility and card payment', async () => {
  const { token } = buyer;
  const product = await createProduct('Coffee', 12345, 5);
  const extra = await createProduct('Cup', 150, 2);
  await setQuantity(token, product.id, 1);
  await setQuantity(token, product.id, 3);
  await setQuantity(token, extra.id, 1);
  assert.equal((await request('DELETE', `/cart/items/${extra.id}`, { token })).status, 204);
  assert.deepEqual((await request('GET', '/cart', { token })).data, {
    items: [{ productId: product.id, name: 'Coffee', stock: 5, quantity: 3, priceCents: 12345 }],
    totalCents: 37035,
  });
  assert.deepEqual((await request('GET', '/cart', { token: otherBuyer.token })).data.items, []);
  const result = await request('POST', '/orders', { token });
  assert.equal(result.status, 201);
  const order = result.data;
  assert.equal(order.status, 'pending_payment');
  assert.equal(order.userId, buyer.user.id);
  assert.equal(order.totalCents, 37035);
  assert.deepEqual(order.items, [{ productId: product.id, name: 'Coffee', quantity: 3, priceCents: 12345 }]);
  assert.equal(await stockOf(product.id), 2);
  assert.deepEqual((await request('GET', '/cart', { token })).data, { items: [], totalCents: 0 });
  assert.equal((await request('POST', '/orders', { token })).status, 409);

  const path = `/orders/${order.id}`;
  assert.deepEqual((await request('GET', '/orders', { token })).data, [order]);
  assert.deepEqual((await request('GET', '/orders', { token: otherBuyer.token })).data, []);
  assert.deepEqual((await request('GET', '/orders', { token: admin.token })).data, [order]);
  assert.equal((await request('GET', path, { token: otherBuyer.token })).status, 404);
  assert.deepEqual((await request('GET', path, { token: admin.token })).data, order);
  assert.equal((await request('POST', `${path}/cancel`, { token: otherBuyer.token })).status, 404);
  const body = { cardToken: 'tok_visa' };
  assert.equal((await request('POST', `${path}/pay`, { token: otherBuyer.token, body })).status, 404);
  assert.equal((await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_declined' } })).status, 402);
  assert.deepEqual((await request('GET', path, { token })).data, order);

  const payment = await request('POST', `${path}/pay`, { token, body });
  assert.equal(payment.status, 200);
  assert.equal(payment.data.status, 'paid');
  assert.equal(payment.data.paymentMethod, 'card');
  assert.match(payment.data.paymentReference, /^[\da-f-]{36}$/);
  assert.deepEqual(await request('POST', `${path}/pay`, { token, body }), payment);
  assert.equal((await request('POST', `${path}/cancel`, { token })).status, 409);
  assert.equal(await stockOf(product.id), 2);
});

test('cancellation restores every order line once and prevents payment', async () => {
  const { token } = otherBuyer;
  const first = await createProduct('Notebook', 149, 7);
  const second = await createProduct('Pen', 99, 3);
  await setQuantity(token, first.id, 3);
  await setQuantity(token, second.id, 2);
  const result = await request('POST', '/orders', { token });
  assert.equal(result.status, 201);
  assert.equal(await stockOf(first.id), 4);
  assert.equal(await stockOf(second.id), 1);
  const path = `/orders/${result.data.id}`;
  const cancellations = await Promise.all([
    request('POST', `${path}/cancel`, { token }),
    request('POST', `${path}/cancel`, { token }),
  ]);
  assert.deepEqual(cancellations[0], cancellations[1]);
  assert.equal(cancellations[0].status, 200);
  assert.equal(cancellations[0].data.status, 'cancelled');
  assert.equal(await stockOf(first.id), 7);
  assert.equal(await stockOf(second.id), 3);
  assert.equal((await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } })).status, 409);
  assert.equal((await request('GET', '/orders', { token })).data.length, 1);
  assert.equal((await request('GET', '/orders', { token: admin.token })).data.length, 2);
});

test('concurrent checkout reserves the last item for one buyer and preserves the losing cart', async () => {
  const scarce = await createProduct('Last copy', 18000, 1);
  const common = await createProduct('Bookmark', 200, 8);
  const buyers = [buyer, otherBuyer];
  for (const { token } of buyers) {
    await setQuantity(token, scarce.id, 1);
    await setQuantity(token, common.id, 2);
  }

  const results = await Promise.all(buyers.map(({ token }) => request('POST', '/orders', { token })));
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  assert.equal(await stockOf(scarce.id), 0);
  assert.equal(await stockOf(common.id), 6);
  const losingBuyer = buyers[results.findIndex(result => result.status === 409)];
  const cart = (await request('GET', '/cart', { token: losingBuyer.token })).data;
  assert.equal(cart.totalCents, 18400);
  assert.equal(cart.items.length, 2);
  for (const { productId } of cart.items) {
    assert.equal((await request('DELETE', `/cart/items/${productId}`, { token: losingBuyer.token })).status, 204);
  }
});

test('concurrent payment and cancellation allow exactly one final transition', async () => {
  const { token } = buyer;
  const product = await createProduct('Album', 3100, 1);
  await setQuantity(token, product.id, 1);
  const result = await request('POST', '/orders', { token });
  assert.equal(result.status, 201);
  const path = `/orders/${result.data.id}`;
  const [payment, cancellation] = await Promise.all([
    request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } }),
    request('POST', `${path}/cancel`, { token }),
  ]);
  assert.deepEqual([payment.status, cancellation.status].sort(), [200, 409]);
  const order = (await request('GET', path, { token })).data;
  assert.equal(order.status, payment.status === 200 ? 'paid' : 'cancelled');
  assert.equal(await stockOf(product.id), payment.status === 200 ? 0 : 1);
});

test('PayPal checkout belongs to the order and can be captured once by its buyer', async () => {
  const { token } = buyer;
  const product = await createProduct('PayPal order', 2345, 2);
  await setQuantity(token, product.id, 1);
  const checkout = await request('POST', '/orders', { token });
  assert.equal(checkout.status, 201);
  const path = `/orders/${checkout.data.id}`;

  assert.equal((await request('POST', `${path}/paypal/checkout`, { token: otherBuyer.token })).status, 404);
  const started = await request('POST', `${path}/paypal/checkout`, { token });
  assert.equal(started.status, 200);
  assert.match(started.data.checkoutId, /^[\da-f-]{36}$/);
  assert.deepEqual(await request('POST', `${path}/paypal/checkout`, { token }), started);
  assert.deepEqual((await request('GET', path, { token })).data, checkout.data);

  const pay = body => request('POST', `${path}/pay`, { token, body });
  assert.equal((await pay({ method: 'cash' })).status, 400);
  assert.equal((await pay({ method: 'paypal', cardToken: 'tok_visa' })).status, 400);
  assert.equal((await pay({ method: 'paypal', checkoutId: randomUUID() })).status, 402);
  assert.equal((await request('GET', path, { token })).data.status, 'pending_payment');
  const body = { method: 'paypal', checkoutId: started.data.checkoutId };
  assert.equal((await request('POST', `${path}/pay`, { token: otherBuyer.token, body })).status, 404);

  const [payment, retry] = await Promise.all([pay(body), pay(body)]);
  assert.deepEqual(retry, payment);
  assert.equal(payment.status, 200);
  assert.equal(payment.data.status, 'paid');
  assert.equal(payment.data.paymentMethod, 'paypal');
  assert.match(payment.data.paymentReference, /^[\da-f-]{36}$/);
  assert.notEqual(payment.data.paymentReference, body.checkoutId);
  assert.deepEqual((await request('GET', path, { token: admin.token })).data, payment.data);
  assert.equal((await pay({ method: 'card', cardToken: 'tok_visa' })).status, 409);
  assert.equal((await request('POST', `${path}/cancel`, { token })).status, 409);
  assert.equal(await stockOf(product.id), 1);
});

test('buyer can choose card after opening PayPal checkout and only one method can settle the order', async () => {
  const { token } = buyer;
  const product = await createProduct('Payment choice', 8900, 1);
  await setQuantity(token, product.id, 1);
  const checkout = await request('POST', '/orders', { token });
  assert.equal(checkout.status, 201);
  const path = `/orders/${checkout.data.id}`;
  const started = await request('POST', `${path}/paypal/checkout`, { token });
  assert.equal(started.status, 200);

  const [card, paypal] = await Promise.all([
    request('POST', `${path}/pay`, { token, body: { method: 'card', cardToken: 'tok_visa' } }),
    request('POST', `${path}/pay`, { token, body: { method: 'paypal', checkoutId: started.data.checkoutId } }),
  ]);
  assert.deepEqual([card.status, paypal.status].sort(), [200, 409]);
  const order = (await request('GET', path, { token })).data;
  assert.equal(order.paymentMethod, card.status === 200 ? 'card' : 'paypal');
  assert.equal(await stockOf(product.id), 0);
});

test('opening a PayPal checkout allows cancellation and prevents subsequent capture', async () => {
  const { token } = buyer;
  const product = await createProduct('Cancelled PayPal order', 900, 1);
  await setQuantity(token, product.id, 1);
  const checkout = await request('POST', '/orders', { token });
  assert.equal(checkout.status, 201);
  const path = `/orders/${checkout.data.id}`;
  const started = await request('POST', `${path}/paypal/checkout`, { token });
  assert.equal(started.status, 200);

  const cancelled = await request('POST', `${path}/cancel`, { token });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.equal(cancelled.data.paymentMethod, null);
  assert.equal(await stockOf(product.id), 1);
  assert.equal((await request('POST', `${path}/pay`, {
    token, body: { method: 'paypal', checkoutId: started.data.checkoutId },
  })).status, 409);
});
