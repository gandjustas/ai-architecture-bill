const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { promisify } = require('node:util');
const { after, before, test } = require('node:test');
const { Pool } = require('pg');
const { createApp } = require('../dist/app');
const { createPool } = require('../dist/db');
const { HttpError } = require('../dist/http');
const { migrate } = require('../dist/migrate');
const payments = require('../dist/payments');

const schema = `orders_test_${randomUUID().replaceAll('-', '')}`;
const password = 'test-password';
const cancellationReason = 'Покупатель передумал';
const defaultAddress = { region: 'north', line1: 'First street, 10' };
const runFile = promisify(execFile);
let rootPool;
let pool;
let server;
let baseUrl;
let buyer;
let otherBuyer;
let admin;
let manager;
let support;

async function request(method, path, { token, body, idempotencyKey } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: JSON.stringify(body) });
  return { status: res.status, data: res.status === 204 ? undefined : await res.json() };
}

function cancel(path, token, reason = cancellationReason) {
  return request('POST', `${path}/cancel`, { token, body: { reason } });
}

function returnItems(path, token, items, idempotencyKey, reason) {
  return request('POST', `${path}/returns`, { token, idempotencyKey, body: { items, reason } });
}

function checkoutOrder(options) {
  return request('POST', '/orders', {
    ...options, body: { deliveryAddress: defaultAddress, ...options.body },
  });
}

async function register(email, extra = {}) {
  return request('POST', '/auth/register', { body: { email, password, region: 'north', ...extra } });
}

async function login(email) {
  const result = await request('POST', '/auth/login', { body: { email, password } });
  assert.equal(result.status, 200);
  return result.data;
}

async function createProduct(name, priceCents, stock, currency) {
  const result = await request('POST', '/products', { token: admin.token, body: { name, priceCents, stock, currency } });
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

async function noticesFor(orderId) {
  const { rows } = await pool.query(`
    SELECT recipient, message FROM cancellation_notifications WHERE order_id = $1
  `, [orderId]);
  return rows;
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

  const registration = await register('Buyer@Example.test', { role: 'admin', region: ' SOUTH ' });
  assert.equal(registration.status, 201);
  assert.equal(registration.data.role, 'customer');
  assert.equal(registration.data.email, 'buyer@example.test');
  assert.equal(registration.data.region, 'south');
  assert.equal((await register('other@example.test')).status, 201);
  assert.equal((await register('admin@example.test')).status, 201);
  assert.equal((await register('manager@example.test', { role: 'manager' })).data.role, 'customer');
  assert.equal((await register('support@example.test', { role: 'support' })).data.role, 'customer');
  const cliOptions = { env: { ...process.env, DATABASE_URL: url.toString() } };
  await runFile(process.execPath, ['dist/grant-admin.js', 'admin@example.test'], cliOptions);
  await runFile(process.execPath, ['dist/grant-role.js', 'manager@example.test', 'manager'], cliOptions);
  await runFile(process.execPath, ['dist/grant-role.js', 'support@example.test', 'support'], cliOptions);
  buyer = await login('BUYER@example.test');
  otherBuyer = await login('other@example.test');
  admin = await login('admin@example.test');
  manager = await login('manager@example.test');
  support = await login('support@example.test');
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
  assert.equal(product.currency, 'RUB');
  assert.ok((await request('GET', '/products')).data.some(item => item.id === product.id && item.priceCents === 15999));
});

test('cart changes, checkout, order visibility, card payment and full refund', async t => {
  const { token } = buyer;
  const product = await createProduct('Coffee', 12345, 5);
  const extra = await createProduct('Cup', 150, 2);
  await setQuantity(token, product.id, 1);
  await setQuantity(token, product.id, 3);
  await setQuantity(token, extra.id, 1);
  assert.equal((await request('DELETE', `/cart/items/${extra.id}`, { token })).status, 204);
  assert.deepEqual((await request('GET', '/cart', { token })).data, {
    items: [{ productId: product.id, name: 'Coffee', stock: 5, quantity: 3, priceCents: 12345, currency: 'RUB' }],
    currency: 'RUB',
    totalCents: 37035,
  });
  assert.deepEqual((await request('GET', '/cart', { token: otherBuyer.token })).data.items, []);
  const result = await checkoutOrder({ token });
  assert.equal(result.status, 201);
  const order = result.data;
  assert.equal(order.status, 'pending_payment');
  assert.equal(order.userId, buyer.user.id);
  assert.equal(order.totalCents, 37035);
  assert.equal(order.subtotalCents, 37035);
  assert.equal(order.discountCents, 0);
  assert.equal(order.promoCode, null);
  assert.equal(order.currency, 'RUB');
  assert.deepEqual(order.items, [{ productId: product.id, name: 'Coffee', quantity: 3, priceCents: 12345, currency: 'RUB', returnedQuantity: 0 }]);
  assert.equal(await stockOf(product.id), 2);
  assert.deepEqual((await request('GET', '/cart', { token })).data, { items: [], currency: null, totalCents: 0 });
  assert.equal((await checkoutOrder({ token })).status, 409);

  const path = `/orders/${order.id}`;
  assert.deepEqual((await request('GET', '/orders', { token })).data, [order]);
  assert.deepEqual((await request('GET', '/orders', { token: otherBuyer.token })).data, []);
  assert.deepEqual((await request('GET', '/orders', { token: admin.token })).data, [order]);
  assert.equal((await request('GET', path, { token: otherBuyer.token })).status, 404);
  assert.deepEqual((await request('GET', path, { token: admin.token })).data, order);
  assert.equal((await cancel(path, otherBuyer.token)).status, 404);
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
  assert.equal(await stockOf(product.id), 2);

  const refundCard = t.mock.method(payments, 'refundCard');
  const refundPayPal = t.mock.method(payments.paypal, 'refundCapture');
  const [cancelled, retry] = await Promise.all([
    cancel(path, token),
    cancel(path, token),
  ]);
  assert.deepEqual(cancelled, retry);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.equal(cancelled.data.cancellationReason, cancellationReason);
  assert.equal(cancelled.data.paymentReference, payment.data.paymentReference);
  assert.equal(refundCard.mock.callCount(), 1);
  assert.equal(refundPayPal.mock.callCount(), 0);
  assert.deepEqual(refundCard.mock.calls[0].arguments, [payment.data.paymentReference, 37035, 'RUB', cancellationReason]);
  assert.deepEqual(cancelled.data.refund, {
    provider: 'card', amountCents: 37035, currency: 'RUB', reference: refundCard.mock.calls[0].result.refundId,
    reason: cancellationReason,
  });
  assert.deepEqual(await cancel(path, token, 'Другая причина при повторе'), cancelled);
  assert.equal(refundCard.mock.callCount(), 1);
  assert.equal(await stockOf(product.id), 5);
  const notices = await noticesFor(order.id);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].recipient, buyer.user.email);
  assert.ok(notices[0].message.includes('370.35 RUB'));
  assert.ok(notices[0].message.includes(cancellationReason));
});

test('cancellation restores every order line once and prevents payment', async () => {
  const { token } = otherBuyer;
  const first = await createProduct('Notebook', 149, 7);
  const second = await createProduct('Pen', 99, 3);
  await setQuantity(token, first.id, 3);
  await setQuantity(token, second.id, 2);
  const result = await checkoutOrder({ token });
  assert.equal(result.status, 201);
  assert.equal(await stockOf(first.id), 4);
  assert.equal(await stockOf(second.id), 1);
  const path = `/orders/${result.data.id}`;
  const cancellations = await Promise.all([
    cancel(path, token),
    cancel(path, token),
  ]);
  assert.deepEqual(cancellations[0], cancellations[1]);
  assert.equal(cancellations[0].status, 200);
  assert.equal(cancellations[0].data.status, 'cancelled');
  assert.equal(cancellations[0].data.refund, null);
  assert.equal(cancellations[0].data.cancellationReason, cancellationReason);
  assert.equal(await stockOf(first.id), 7);
  assert.equal(await stockOf(second.id), 3);
  const notices = await noticesFor(result.data.id);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].recipient, otherBuyer.user.email);
  assert.equal(notices[0].message.includes('Возврат'), false);
  assert.ok(notices[0].message.includes(cancellationReason));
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

  const results = await Promise.all(buyers.map(({ token }) => checkoutOrder({ token })));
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

test('concurrent payment and cancellation refund only if the payment happened first', async () => {
  const { token } = buyer;
  const product = await createProduct('Album', 13100, 1);
  await setQuantity(token, product.id, 1);
  const result = await checkoutOrder({ token });
  assert.equal(result.status, 201);
  const path = `/orders/${result.data.id}`;
  const [payment, cancellation] = await Promise.all([
    request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } }),
    cancel(path, token),
  ]);
  assert.equal(cancellation.status, 200);
  assert.ok([200, 409].includes(payment.status));
  const order = (await request('GET', path, { token })).data;
  assert.deepEqual(order, cancellation.data);
  assert.equal(order.status, 'cancelled');
  assert.equal(order.refund?.provider ?? null, payment.status === 200 ? 'card' : null);
  assert.equal(await stockOf(product.id), 1);
});

test('PayPal checkout belongs to the order and its capture can be refunded through PayPal', async t => {
  const { token } = buyer;
  const product = await createProduct('PayPal order', 12345, 2);
  await setQuantity(token, product.id, 1);
  const checkout = await checkoutOrder({ token });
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
  assert.equal(await stockOf(product.id), 1);

  const refundPayPal = t.mock.method(payments.paypal, 'refundCapture');
  const refundCard = t.mock.method(payments, 'refundCard');
  const cancelled = await cancel(path, token);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.equal(refundCard.mock.callCount(), 0);
  assert.equal(refundPayPal.mock.callCount(), 1);
  assert.deepEqual(refundPayPal.mock.calls[0].arguments, [payment.data.paymentReference, {
    amount: { currencyCode: 'RUB', value: '123.45' },
    noteToPayer: cancellationReason,
  }]);
  assert.deepEqual(cancelled.data.refund, {
    provider: 'paypal', amountCents: 12345, currency: 'RUB', reference: refundPayPal.mock.calls[0].result.id,
    reason: cancellationReason,
  });
  assert.deepEqual((await request('GET', path, { token })).data, cancelled.data);
  assert.equal(await stockOf(product.id), 2);
});

for (const [currency, minimum, display] of [
  ['RUB', 10000, '100.00 RUB'], ['USD', 200, '2.00 USD'], ['EUR', 200, '2.00 EUR'],
]) {
  test(`payment minimum for ${currency} applies to card and PayPal`, async t => {
    const { token } = buyer;
    const charge = t.mock.method(payments, 'chargeCard');
    const createPayPal = t.mock.method(payments.paypal, 'createOrder');
    const capture = t.mock.method(payments.paypal, 'captureOrder');
    const belowMinimum = await createProduct(`Below payment minimum in ${currency}`, minimum - 1, 1, currency);
    await setQuantity(token, belowMinimum.id, 1);
    const checkout = await checkoutOrder({ token });
    assert.equal(checkout.status, 201);
    assert.equal(checkout.data.totalCents, minimum - 1);
    const path = `/orders/${checkout.data.id}`;
    const rejected = { status: 422, data: { error: `Minimum order payment is ${display}` } };

    assert.deepEqual(await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } }), rejected);
    assert.deepEqual(await request('POST', `${path}/paypal/checkout`, { token }), rejected);
    const oldCheckoutId = randomUUID();
    await pool.query('INSERT INTO order_paypal_checkouts (id, order_id, amount_cents) VALUES ($1, $2, $3)',
      [oldCheckoutId, checkout.data.id, minimum - 1]);
    assert.deepEqual(await request('POST', `${path}/pay`, {
      token, body: { method: 'paypal', checkoutId: oldCheckoutId },
    }), rejected);
    for (const gateway of [charge, createPayPal, capture]) assert.equal(gateway.mock.callCount(), 0);
    assert.deepEqual((await request('GET', path, { token })).data, checkout.data);
    assert.equal(await stockOf(belowMinimum.id), 0);
    const cancelled = await cancel(path, token);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.refund, null);
    assert.equal(await stockOf(belowMinimum.id), 1);

    const atMinimum = await createProduct(`Payment minimum in ${currency}`, minimum / 2, 4, currency);
    for (const method of ['card', 'paypal']) {
      await setQuantity(token, atMinimum.id, 2);
      const order = await checkoutOrder({ token });
      assert.equal(order.status, 201);
      assert.equal(order.data.totalCents, minimum);
      const orderPath = `/orders/${order.data.id}`;
      let body = { method, cardToken: 'tok_visa' };
      if (method === 'paypal') {
        const started = await request('POST', `${orderPath}/paypal/checkout`, { token });
        assert.equal(started.status, 200);
        body = { method, checkoutId: started.data.checkoutId };
      }
      const paid = await request('POST', `${orderPath}/pay`, { token, body });
      assert.equal(paid.status, 200);
      assert.equal(paid.data.status, 'paid');
      assert.equal(paid.data.paymentMethod, method);
    }
    for (const gateway of [charge, createPayPal, capture]) assert.equal(gateway.mock.callCount(), 1);
  });
}

test('a payment made before the minimum was introduced can still be refunded', async t => {
  const { token } = buyer;
  const product = await createProduct('Previously paid low-value order', 199, 1, 'USD');
  await setQuantity(token, product.id, 1);
  const checkout = await checkoutOrder({ token });
  assert.equal(checkout.status, 201);
  const reference = randomUUID();
  await pool.query(`INSERT INTO order_payments (reference, order_id, method, amount_cents) VALUES ($1, $2, 'card', 199)`,
    [reference, checkout.data.id]);
  await pool.query("UPDATE orders SET status = 'paid' WHERE id = $1", [checkout.data.id]);

  const charge = t.mock.method(payments, 'chargeCard');
  const path = `/orders/${checkout.data.id}`;
  const replay = await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } });
  assert.equal(replay.status, 200);
  assert.equal(replay.data.paymentReference, reference);
  assert.equal(charge.mock.callCount(), 0);
  const cancelled = await cancel(path, token);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.refund.amountCents, 199);
  assert.equal(cancelled.data.refund.currency, 'USD');
});

test('buyer can choose card after opening PayPal checkout and only one method can settle the order', async () => {
  const { token } = buyer;
  const product = await createProduct('Payment choice', 18900, 1);
  await setQuantity(token, product.id, 1);
  const checkout = await checkoutOrder({ token });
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
  const product = await createProduct('Cancelled PayPal order', 10900, 1);
  await setQuantity(token, product.id, 1);
  const checkout = await checkoutOrder({ token });
  assert.equal(checkout.status, 201);
  const path = `/orders/${checkout.data.id}`;
  const started = await request('POST', `${path}/paypal/checkout`, { token });
  assert.equal(started.status, 200);

  const cancelled = await cancel(path, token);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.equal(cancelled.data.paymentMethod, null);
  assert.equal(await stockOf(product.id), 1);
  assert.equal((await request('POST', `${path}/pay`, {
    token, body: { method: 'paypal', checkoutId: started.data.checkoutId },
  })).status, 409);
});

test('only an administrator can mark a paid order delivered and delivery blocks cancellation', async t => {
  const { token } = buyer;
  const product = await createProduct('Delivered order', 10455, 2);
  await setQuantity(token, product.id, 1);
  const checkout = await checkoutOrder({ token });
  assert.equal(checkout.status, 201);
  const path = `/orders/${checkout.data.id}`;

  assert.equal((await request('POST', `${path}/deliver`, { token })).status, 403);
  assert.equal((await request('POST', `${path}/deliver`, { token: admin.token })).status, 409);
  const paid = await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } });
  assert.equal(paid.status, 200);
  const delivered = await request('POST', `${path}/deliver`, { token: admin.token });
  assert.equal(delivered.status, 200);
  assert.deepEqual(delivered.data, { ...paid.data, status: 'delivered' });
  assert.deepEqual(await request('POST', `${path}/deliver`, { token: admin.token }), delivered);
  const refundCard = t.mock.method(payments, 'refundCard');
  assert.equal((await cancel(path, token)).status, 409);
  assert.equal((await cancel(path, admin.token)).status, 409);
  assert.equal(refundCard.mock.callCount(), 0);
  assert.deepEqual((await request('GET', path, { token })).data, delivered.data);
  assert.equal(await stockOf(product.id), 1);
  assert.deepEqual(await noticesFor(checkout.data.id), []);
});

test('a provider refund failure leaves the order paid, and cancellation can be retried', async t => {
  const { token } = buyer;
  const product = await createProduct('Refund retry', 10560, 1);
  await setQuantity(token, product.id, 1);
  const checkout = await checkoutOrder({ token });
  assert.equal(checkout.status, 201);
  const path = `/orders/${checkout.data.id}`;
  const paid = await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } });
  assert.equal(paid.status, 200);

  const refundCard = t.mock.method(payments, 'refundCard', () => {
    throw new HttpError(502, 'Refund provider unavailable');
  }, { times: 1 });
  assert.equal((await cancel(path, token)).status, 502);
  assert.equal(refundCard.mock.callCount(), 1);
  assert.deepEqual((await request('GET', path, { token })).data, paid.data);
  assert.equal(await stockOf(product.id), 0);
  assert.deepEqual(await noticesFor(checkout.data.id), []);

  const cancelled = await cancel(path, token);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.refund.amountCents, 10560);
  assert.equal(await stockOf(product.id), 1);
  assert.equal((await noticesFor(checkout.data.id)).length, 1);
  assert.equal((await request('POST', `${path}/deliver`, { token: admin.token })).status, 409);
});

test('concurrent delivery and cancellation allow only one outcome', async () => {
  const { token } = buyer;
  const product = await createProduct('Delivery conflict', 10875, 1);
  await setQuantity(token, product.id, 1);
  const checkout = await checkoutOrder({ token });
  assert.equal(checkout.status, 201);
  const path = `/orders/${checkout.data.id}`;
  assert.equal((await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } })).status, 200);

  const [delivery, cancellation] = await Promise.all([
    request('POST', `${path}/deliver`, { token: admin.token }),
    cancel(path, token),
  ]);
  assert.deepEqual([delivery.status, cancellation.status].sort(), [200, 409]);
  const order = (await request('GET', path, { token })).data;
  const cancelled = cancellation.status === 200;
  assert.equal(order.status, cancelled ? 'cancelled' : 'delivered');
  assert.equal(order.refund?.amountCents ?? null, cancelled ? 10875 : null);
  assert.equal(await stockOf(product.id), cancelled ? 1 : 0);
  assert.equal((await noticesFor(order.id)).length, cancelled ? 1 : 0);
});

test('checkout rejects a mixed-currency basket without changing the order list, stock or basket', async () => {
  const { token } = buyer;
  const usd = await createProduct('USD product', 1250, 3, 'USD');
  const otherUsd = await createProduct('Second USD product', 60, 3, 'USD');
  const eur = await createProduct('EUR product', 990, 2, 'EUR');
  assert.equal((await request('POST', '/products', {
    token: admin.token, body: { name: 'Unsupported currency', priceCents: 10, stock: 1, currency: 'GBP' },
  })).status, 400);
  const catalog = (await request('GET', '/products')).data;
  assert.equal(catalog.find(item => item.id === usd.id).currency, 'USD');
  assert.equal(catalog.find(item => item.id === eur.id).currency, 'EUR');
  await setQuantity(token, usd.id, 2);
  await setQuantity(token, otherUsd.id, 1);
  await setQuantity(token, eur.id, 1);

  const orders = (await request('GET', '/orders', { token })).data;
  const mixed = (await request('GET', '/cart', { token })).data;
  assert.equal(mixed.currency, null);
  assert.equal(mixed.totalCents, null);
  assert.equal(mixed.items.length, 3);
  assert.deepEqual([...new Set(mixed.items.map(item => item.currency))].sort(), ['EUR', 'USD']);
  assert.equal((await checkoutOrder({ token })).status, 409);
  assert.deepEqual((await request('GET', '/cart', { token })).data, mixed);
  assert.deepEqual((await request('GET', '/orders', { token })).data, orders);
  assert.deepEqual(await Promise.all([stockOf(usd.id), stockOf(otherUsd.id), stockOf(eur.id)]), [3, 3, 2]);

  assert.equal((await request('DELETE', `/cart/items/${eur.id}`, { token })).status, 204);
  const cart = (await request('GET', '/cart', { token })).data;
  assert.equal(cart.currency, 'USD');
  assert.equal(cart.totalCents, 2560);
  const order = await checkoutOrder({ token });
  assert.equal(order.status, 201);
  assert.equal(order.data.currency, 'USD');
  assert.equal(order.data.totalCents, 2560);
  assert.equal(order.data.items.length, 2);
  assert.ok(order.data.items.every(item => item.currency === 'USD'));
});

test('card charge and refund use the saved USD amount and currency', async t => {
  const { token } = buyer;
  const product = await createProduct('Card USD', 115, 2, 'USD');
  await setQuantity(token, product.id, 2);
  const order = await checkoutOrder({ token });
  assert.equal(order.status, 201);
  assert.equal(order.data.currency, 'USD');
  await pool.query("UPDATE products SET currency = 'RUB', price_cents = 40 WHERE id = $1", [product.id]);

  const charge = t.mock.method(payments, 'chargeCard');
  const refund = t.mock.method(payments, 'refundCard');
  const path = `/orders/${order.data.id}`;
  const paid = await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.currency, 'USD');
  assert.deepEqual(paid.data.items, order.data.items);
  assert.deepEqual(charge.mock.calls[0].arguments, ['tok_visa', 230, 'USD']);
  const cancelled = await cancel(path, token);
  assert.equal(cancelled.status, 200);
  assert.deepEqual(refund.mock.calls[0].arguments, [paid.data.paymentReference, 230, 'USD', cancellationReason]);
  assert.equal(cancelled.data.refund.currency, 'USD');
  assert.equal(cancelled.data.refund.amountCents, 230);
  assert.ok((await noticesFor(order.data.id))[0].message.includes('2.30 USD'));
});

test('PayPal checkout, capture and refund use the EUR order', async t => {
  const { token } = buyer;
  const product = await createProduct('PayPal EUR', 294, 1, 'EUR');
  await setQuantity(token, product.id, 1);
  const order = await checkoutOrder({ token });
  assert.equal(order.status, 201);
  const path = `/orders/${order.data.id}`;

  const create = t.mock.method(payments.paypal, 'createOrder');
  const capture = t.mock.method(payments.paypal, 'captureOrder');
  const refund = t.mock.method(payments.paypal, 'refundCapture');
  const started = await request('POST', `${path}/paypal/checkout`, { token });
  assert.equal(started.status, 200);
  const amount = { currencyCode: 'EUR', value: '2.94' };
  assert.deepEqual(create.mock.calls[0].arguments, [{ referenceId: order.data.id, amount }]);
  const paid = await request('POST', `${path}/pay`, { token, body: { method: 'paypal', checkoutId: started.data.checkoutId } });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.currency, 'EUR');
  assert.deepEqual(capture.mock.calls[0].arguments, [create.mock.calls[0].result.id]);
  const cancelled = await cancel(path, token);
  assert.equal(cancelled.status, 200);
  assert.deepEqual(refund.mock.calls[0].arguments, [paid.data.paymentReference, { amount, noteToPayer: cancellationReason }]);
  assert.equal(cancelled.data.refund.currency, 'EUR');
  assert.equal(cancelled.data.refund.amountCents, 294);
});

test('manager sees orders in their region, while each buyer sees only their own', async () => {
  assert.equal(manager.user.role, 'manager');
  const product = await createProduct('Order visibility', 500, 2);
  const orders = [];
  for (const { token } of [buyer, otherBuyer]) {
    await setQuantity(token, product.id, 1);
    const order = await checkoutOrder({ token });
    assert.equal(order.status, 201);
    orders.push(order.data);
  }

  const all = await request('GET', '/orders', { token: manager.token });
  assert.equal(all.status, 200);
  assert.deepEqual(all, await request('GET', '/orders', { token: admin.token }));
  for (const order of orders) {
    assert.ok(all.data.some(item => item.id === order.id));
    const path = `/orders/${order.id}`;
    assert.deepEqual(await request('GET', path, { token: manager.token }), { status: 200, data: order });
    assert.equal((await request('POST', `${path}/deliver`, { token: manager.token })).status, 403);
  }
  const buyerOrders = await request('GET', '/orders', { token: buyer.token });
  assert.ok(buyerOrders.data.some(order => order.id === orders[0].id));
  assert.ok(buyerOrders.data.every(order => order.userId === buyer.user.id));
  assert.equal((await request('GET', `/orders/${orders[1].id}`, { token: buyer.token })).status, 404);
});

test('support reads payments and refund history, while admin can cancel another buyer’s order', async t => {
  assert.equal(support.user.role, 'support');
  const product = await createProduct('Admin cancellation', 220, 2, 'USD');
  await setQuantity(otherBuyer.token, product.id, 1);
  const checkout = await checkoutOrder({ token: otherBuyer.token });
  assert.equal(checkout.status, 201);
  const orderId = checkout.data.id;
  const path = `/orders/${orderId}`;

  const supportPayments = () => request('GET', '/payments', { token: support.token });
  const before = await supportPayments();
  assert.equal(before.status, 200);
  assert.ok(before.data.every(payment => payment.orderId !== orderId));
  assert.equal((await request('GET', '/payments')).status, 401);
  assert.equal((await request('GET', '/payments', { token: buyer.token })).status, 403);
  assert.equal((await request('GET', '/payments', { token: manager.token })).status, 403);
  assert.equal((await request('GET', '/orders', { token: support.token })).status, 403);
  assert.equal((await request('GET', path, { token: support.token })).status, 403);

  const paid = await request('POST', `${path}/pay`, { token: otherBuyer.token, body: { cardToken: 'tok_visa' } });
  assert.equal(paid.status, 200);
  const payment = { orderId, paymentMethod: 'card', paymentReference: paid.data.paymentReference,
    amountCents: 220, currency: 'USD', refund: null, refunds: [] };
  assert.deepEqual((await supportPayments()).data.find(item => item.orderId === orderId), payment);
  assert.deepEqual(await request('GET', '/payments', { token: admin.token }), await supportPayments());

  const refundCard = t.mock.method(payments, 'refundCard');
  assert.equal((await cancel(path, support.token)).status, 403);
  assert.equal((await cancel(path, buyer.token)).status, 404);
  assert.equal(refundCard.mock.callCount(), 0);
  assert.deepEqual(await noticesFor(orderId), []);
  assert.equal(await stockOf(product.id), 1);

  const reason = 'Администратор отменил по просьбе клиента';
  const cancelled = await cancel(path, admin.token, reason);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.equal(cancelled.data.userId, otherBuyer.user.id);
  assert.equal(cancelled.data.cancellationReason, reason);
  assert.equal(cancelled.data.refund.reason, reason);
  assert.equal(refundCard.mock.callCount(), 1);
  assert.deepEqual((await supportPayments()).data.find(item => item.orderId === orderId), {
    ...payment, refund: cancelled.data.refund, refunds: cancelled.data.payments[0].refunds,
  });
  const [notice] = await noticesFor(orderId);
  assert.equal(notice.recipient, otherBuyer.user.email);
  assert.ok(notice.message.includes(reason));
  assert.equal(await stockOf(product.id), 2);
});

test('cancellation requires a non-blank reason and saves the supplied text', async () => {
  const { token } = buyer;
  const product = await createProduct('Cancellation reason', 10000, 1);
  await setQuantity(token, product.id, 1);
  const checkout = await checkoutOrder({ token });
  assert.equal(checkout.status, 201);
  const path = `/orders/${checkout.data.id}`;

  for (const body of [undefined, {}, { reason: 123 }, { reason: '  \t ' }, { reason: 'а'.repeat(501) }, { reason: 'a\0b' }]) {
    assert.equal((await request('POST', `${path}/cancel`, { token, body })).status, 400);
  }
  assert.deepEqual((await request('GET', path, { token })).data, checkout.data);
  assert.deepEqual(await noticesFor(checkout.data.id), []);
  assert.equal(await stockOf(product.id), 0);

  const cancelled = await cancel(path, token, '  Ошибка в заказе  ');
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.cancellationReason, 'Ошибка в заказе');
  assert.equal(cancelled.data.refund, null);
  assert.equal(await stockOf(product.id), 1);
  assert.equal((await request('POST', `${path}/start-assembly`, { token: admin.token })).status, 409);
});

for (const status of ['pending_payment', 'paid']) {
  test(`starting assembly blocks cancellation of a ${status} order`, async t => {
    const { token } = buyer;
    const product = await createProduct(`Assembly of ${status} order`, 10000, 1);
    await setQuantity(token, product.id, 1);
    const checkout = await checkoutOrder({ token });
    assert.equal(checkout.status, 201);
    assert.equal(checkout.data.assemblyStarted, false);
    const path = `/orders/${checkout.data.id}`;
    const pay = () => request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } });
    if (status === 'paid') assert.equal((await pay()).status, 200);

    assert.equal((await request('POST', `${path}/start-assembly`, { token })).status, 403);
    assert.equal((await request('POST', `${path}/start-assembly`, { token: manager.token })).status, 403);
    const assembly = await request('POST', `${path}/start-assembly`, { token: admin.token });
    assert.equal(assembly.status, 200);
    assert.equal(assembly.data.status, status);
    assert.equal(assembly.data.assemblyStarted, true);
    assert.deepEqual(await request('POST', `${path}/start-assembly`, { token: admin.token }), assembly);

    const refund = t.mock.method(payments, 'refundCard');
    assert.equal((await cancel(path, token)).status, 409);
    assert.equal((await cancel(path, admin.token)).status, 409);
    assert.equal(refund.mock.callCount(), 0);
    assert.equal(await stockOf(product.id), 0);
    assert.deepEqual(await noticesFor(checkout.data.id), []);
    assert.deepEqual((await request('GET', path, { token })).data, assembly.data);
    if (status === 'pending_payment') assert.equal((await pay()).status, 200);
  });
}

test('concurrent assembly and cancellation allow only one outcome', async () => {
  const { token } = buyer;
  const product = await createProduct('Assembly conflict', 10000, 1);
  await setQuantity(token, product.id, 1);
  const checkout = await checkoutOrder({ token });
  assert.equal(checkout.status, 201);
  const path = `/orders/${checkout.data.id}`;
  const [assembly, cancellation] = await Promise.all([
    request('POST', `${path}/start-assembly`, { token: admin.token }),
    cancel(path, token),
  ]);
  assert.deepEqual([assembly.status, cancellation.status].sort(), [200, 409]);
  const { data: order } = await request('GET', path, { token });
  const cancelled = cancellation.status === 200;
  assert.equal(order.status, cancelled ? 'cancelled' : 'pending_payment');
  assert.equal(order.assemblyStarted, !cancelled);
  assert.equal(order.cancellationReason, cancelled ? cancellationReason : null);
  assert.equal(await stockOf(product.id), cancelled ? 1 : 0);
  assert.equal((await noticesFor(order.id)).length, cancelled ? 1 : 0);
});

test('checkout chooses the largest discount and rounds it down to a whole minor unit', async () => {
  const { token } = buyer;
  const cases = [
    { currency: 'RUB', subtotal: 499999, discount: 0 },
    { currency: 'RUB', subtotal: 500000, discount: 0 },
    { currency: 'RUB', subtotal: 500001, discount: 50000 },
    { currency: 'RUB', subtotal: 500006, promoCode: 'SALE20', discount: 100001 },
    { currency: 'RUB', subtotal: 10001, promoCode: 'SALE20', discount: 2000 },
    { currency: 'USD', subtotal: 600000, discount: 0 },
    { currency: 'EUR', subtotal: 301, promoCode: 'SALE20', discount: 60 },
  ];
  for (const { currency, subtotal, promoCode, discount } of cases) {
    const product = await createProduct(`Discount ${currency} ${subtotal}`, subtotal, 1, currency);
    await setQuantity(token, product.id, 1);
    const cart = await request('GET', '/cart', { token });
    assert.equal(cart.data.totalCents, subtotal);
    const order = await checkoutOrder({ token, body: promoCode ? { promoCode } : undefined });
    assert.equal(order.status, 201);
    assert.equal(order.data.currency, currency);
    assert.equal(order.data.subtotalCents, subtotal);
    assert.equal(order.data.discountCents, discount);
    assert.equal(order.data.totalCents, subtotal - discount);
    assert.equal(order.data.promoCode, promoCode ?? null);
    assert.equal(order.data.items[0].priceCents, subtotal);
    const detail = await request('GET', `/orders/${order.data.id}`, { token });
    assert.deepEqual(detail.data, order.data);
  }
});

test('an unknown promo code leaves the cart and stock intact', async () => {
  const { token } = buyer;
  const product = await createProduct('Retry promo', 30000, 2);
  await setQuantity(token, product.id, 1);
  const orders = await request('GET', '/orders', { token });
  const cart = await request('GET', '/cart', { token });
  assert.equal((await checkoutOrder({ token, body: { promoCode: 'SALE50' } })).status, 400);
  assert.deepEqual(await request('GET', '/cart', { token }), cart);
  assert.deepEqual(await request('GET', '/orders', { token }), orders);
  assert.equal(await stockOf(product.id), 2);

  const retried = await checkoutOrder({ token, body: { promoCode: 'SALE20' } });
  assert.equal(retried.status, 201);
  assert.equal(retried.data.totalCents, 24000);
  await assert.rejects(pool.query('UPDATE orders SET discount_cents = total_cents + 1 WHERE id = $1', [retried.data.id]),
    { code: '23514', constraint: 'orders_discount_check' });
});

test('minimum payment uses the final price after applying the promo code', async t => {
  const { token } = buyer;
  const charge = t.mock.method(payments, 'chargeCard');
  const create = t.mock.method(payments.paypal, 'createOrder');
  const belowMinimum = await createProduct('Discount below payment minimum', 248, 1, 'USD');
  await setQuantity(token, belowMinimum.id, 1);
  const order = await checkoutOrder({ token, body: { promoCode: 'SALE20' } });
  assert.equal(order.status, 201);
  assert.equal(order.data.totalCents, 199);
  const path = `/orders/${order.data.id}`;
  assert.equal((await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } })).status, 422);
  assert.equal((await request('POST', `${path}/paypal/checkout`, { token })).status, 422);
  assert.equal(charge.mock.callCount(), 0);
  assert.equal(create.mock.callCount(), 0);
  assert.deepEqual((await request('GET', path, { token })).data, order.data);

  const atMinimum = await createProduct('Discount to payment minimum', 250, 1, 'USD');
  await setQuantity(token, atMinimum.id, 1);
  const eligible = await checkoutOrder({ token, body: { promoCode: 'SALE20' } });
  assert.equal(eligible.status, 201);
  assert.equal(eligible.data.totalCents, 200);
  const paid = await request('POST', `/orders/${eligible.data.id}/pay`, { token, body: { cardToken: 'tok_visa' } });
  assert.equal(paid.status, 200);
  assert.deepEqual(charge.mock.calls[0].arguments, ['tok_visa', 200, 'USD']);
});

test('card and PayPal refunds use the amount actually charged after discount', async t => {
  const { token } = buyer;
  const charge = t.mock.method(payments, 'chargeCard');
  const refundCard = t.mock.method(payments, 'refundCard');
  const create = t.mock.method(payments.paypal, 'createOrder');
  const refundPayPal = t.mock.method(payments.paypal, 'refundCapture');
  const cardProduct = await createProduct('Discounted card order', 600005, 1);
  const paypalProduct = await createProduct('Discounted PayPal order', 251, 1, 'EUR');
  const refundAmounts = {};
  for (const [method, product] of [['card', cardProduct], ['paypal', paypalProduct]]) {
    await setQuantity(token, product.id, 1);
    const order = await checkoutOrder({ token, body: { promoCode: 'SALE20' } });
    assert.equal(order.status, 201);
    const path = `/orders/${order.data.id}`;
    let body = { cardToken: 'tok_visa' };
    if (method === 'paypal') {
      const started = await request('POST', `${path}/paypal/checkout`, { token });
      assert.equal(started.status, 200);
      body = { method, checkoutId: started.data.checkoutId };
    }
    const paid = await request('POST', `${path}/pay`, { token, body });
    assert.equal(paid.status, 200);
    const cancelled = await cancel(path, token);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.totalCents, paid.data.totalCents);
    assert.equal(cancelled.data.refund.amountCents, paid.data.totalCents);
    refundAmounts[method] = paid.data;
  }
  assert.deepEqual(charge.mock.calls[0].arguments, ['tok_visa', 480004, 'RUB']);
  assert.deepEqual(refundCard.mock.calls[0].arguments, [refundAmounts.card.paymentReference, 480004, 'RUB', cancellationReason]);
  const amount = { currencyCode: 'EUR', value: '2.01' };
  assert.deepEqual(create.mock.calls[0].arguments, [{ referenceId: refundAmounts.paypal.id, amount }]);
  assert.deepEqual(refundPayPal.mock.calls[0].arguments, [refundAmounts.paypal.paymentReference, {
    amount, noteToPayer: cancellationReason,
  }]);
});

test('one order can be paid by card and multiple PayPal captures up to the exact total', async t => {
  const { token } = buyer;
  const product = await createProduct('Installment order', 20000, 1);
  await setQuantity(token, product.id, 1);
  const checkout = await checkoutOrder({ token, body: { promoCode: 'SALE20' } });
  assert.equal(checkout.status, 201);
  assert.equal(checkout.data.remainingCents, 16000);
  assert.deepEqual(checkout.data.payments, []);
  const path = `/orders/${checkout.data.id}`;
  const charge = t.mock.method(payments, 'chargeCard');
  const create = t.mock.method(payments.paypal, 'createOrder');
  const capture = t.mock.method(payments.paypal, 'captureOrder');
  const cardPart = (amountCents, idempotencyKey) => request('POST', `${path}/pay`, {
    token, body: { method: 'card', cardToken: 'tok_visa', amountCents }, idempotencyKey,
  });
  const [first, retry] = await Promise.all([cardPart(4000, 'card-first'), cardPart(4000, 'card-first')]);
  assert.deepEqual(first, retry);
  assert.equal(first.status, 200);
  assert.equal(first.data.status, 'pending_payment');
  assert.equal(first.data.paidCents, 4000);
  assert.equal(first.data.remainingCents, 12000);
  assert.equal(charge.mock.callCount(), 1);
  assert.equal((await cardPart(4100, 'card-first')).status, 409);
  assert.equal((await cardPart(12001, 'too-much')).status, 409);
  assert.equal((await request('POST', `${path}/deliver`, { token: admin.token })).status, 409);

  const payPalCheckout = amountCents => request('POST', `${path}/paypal/checkout`, { token, body: { amountCents } });
  const payPalCapture = (checkoutId, amountCents) => request('POST', `${path}/pay`, {
    token, body: { method: 'paypal', checkoutId, amountCents },
  });
  const stale = await payPalCheckout(12000);
  assert.equal(stale.status, 200);
  const part = await payPalCheckout(6000);
  assert.equal(part.status, 200);
  assert.equal((await payPalCapture(part.data.checkoutId, 5000)).status, 409);
  const second = await payPalCapture(part.data.checkoutId);
  assert.equal(second.status, 200);
  assert.equal(second.data.status, 'pending_payment');
  assert.equal(second.data.remainingCents, 6000);
  assert.deepEqual(await payPalCapture(part.data.checkoutId), second);
  assert.equal((await payPalCapture(stale.data.checkoutId)).status, 409);

  const finalCheckout = await payPalCheckout(6000);
  assert.notEqual(finalCheckout.data.checkoutId, part.data.checkoutId);
  const paid = await payPalCapture(finalCheckout.data.checkoutId);
  assert.equal(paid.status, 200);
  assert.equal(paid.data.status, 'paid');
  assert.equal(paid.data.paidCents, 16000);
  assert.equal(paid.data.remainingCents, 0);
  assert.equal(paid.data.paymentReference, null);
  assert.deepEqual(paid.data.payments.map(p => p.amountCents).sort(), [4000, 6000, 6000]);
  assert.equal((await cardPart(1, 'overpaid')).status, 409);
  assert.deepEqual(await cardPart(4000, 'card-first'), paid);
  assert.equal(charge.mock.callCount(), 1);
  assert.equal(capture.mock.callCount(), 2);
  assert.deepEqual(create.mock.calls.map(call => call.arguments[0].amount.value), ['120.00', '60.00', '60.00']);

  const refundCard = t.mock.method(payments, 'refundCard');
  const refundPayPal = t.mock.method(payments.paypal, 'refundCapture');
  const cancelled = await cancel(path, token);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.equal(refundCard.mock.callCount(), 1);
  assert.equal(refundPayPal.mock.callCount(), 2);
  assert.ok(cancelled.data.payments.every(p => p.refund.amountCents === p.amountCents));
  const list = await request('GET', '/payments', { token: support.token });
  assert.deepEqual(list.data.filter(p => p.orderId === checkout.data.id).map(({ orderId, ...p }) => p), cancelled.data.payments);
  assert.equal(await stockOf(product.id), 1);
  assert.ok((await noticesFor(checkout.data.id))[0].message.includes('160.00 RUB'));
  assert.deepEqual(await cancel(path, token), cancelled);
  assert.equal(refundPayPal.mock.callCount(), 2);
});

test('concurrent card installments cannot overpay and a declined installment is excluded', async t => {
  const { token } = buyer;
  const product = await createProduct('Concurrent installments', 20000, 1);
  await setQuantity(token, product.id, 1);
  const { data: order, status } = await checkoutOrder({ token });
  assert.equal(status, 201);
  const path = `/orders/${order.id}`;
  const charge = t.mock.method(payments, 'chargeCard');
  const pay = (amountCents, cardToken = 'tok_visa') => request('POST', `${path}/pay`, { token, body: { amountCents, cardToken } });
  for (const invalid of [0, -1, 0.1, '100', Number.MAX_SAFE_INTEGER + 1]) assert.equal((await pay(invalid)).status, 400);
  assert.equal((await pay(14000, 'tok_declined')).status, 402);
  const competing = await Promise.all([pay(14000), pay(14000)]);
  assert.deepEqual(competing.map(result => result.status).sort(), [200, 409]);
  assert.equal(charge.mock.callCount(), 2);
  const paid = await pay(undefined);
  assert.equal(paid.status, 200);
  assert.equal(paid.data.status, 'paid');
  assert.deepEqual(paid.data.payments.map(p => p.amountCents).sort(), [14000, 6000]);
});

test('cancellation of a partially paid order resumes after one refund succeeds and another fails', async t => {
  const { token } = buyer;
  const product = await createProduct('Partial refund retry', 200, 1, 'USD');
  await setQuantity(token, product.id, 1);
  const { data: order, status } = await checkoutOrder({ token });
  assert.equal(status, 201);
  const path = `/orders/${order.id}`;
  const references = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
  t.mock.method(payments, 'chargeCard', () => ({ chargeId: references.shift() }));
  for (const amountCents of [50, 60]) {
    const paid = await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa', amountCents } });
    assert.equal(paid.status, 200);
    assert.equal(paid.data.status, 'pending_payment');
  }
  const realRefund = payments.refundCard;
  let temporaryFailure = true;
  const refund = t.mock.method(payments, 'refundCard', (...args) => {
    if (args[1] === 60 && temporaryFailure) {
      temporaryFailure = false;
      throw new HttpError(502, 'Refund provider unavailable');
    }
    return realRefund(...args);
  });
  assert.equal((await cancel(path, token)).status, 502);
  const current = await request('GET', path, { token });
  assert.equal(current.data.cancellationPending, true);
  assert.deepEqual(current.data.payments.map(p => p.refund?.amountCents ?? null), [50, null]);
  assert.equal(await stockOf(product.id), 0);
  assert.deepEqual(await noticesFor(order.id), []);
  assert.equal((await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa', amountCents: 90 } })).status, 409);
  assert.equal((await request('POST', `${path}/start-assembly`, { token: admin.token })).status, 409);

  const cancelled = await cancel(path, token, 'Retry reason');
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.equal(cancelled.data.cancellationPending, false);
  assert.equal(cancelled.data.cancellationReason, cancellationReason);
  assert.deepEqual(cancelled.data.payments.map(p => p.refund.amountCents), [50, 60]);
  assert.equal(cancelled.data.payments[0].refund.reference, current.data.payments[0].refund.reference);
  assert.equal(refund.mock.callCount(), 3);
  assert.deepEqual(refund.mock.calls.map(call => call.arguments[1]), [50, 60, 60]);
  assert.equal(await stockOf(product.id), 1);
  const notices = await noticesFor(order.id);
  assert.equal(notices.length, 1);
  assert.ok(notices[0].message.includes('1.10 USD'));
});

test('checkout requires a delivery address and uses its normalized region instead of the account region', async () => {
  const { token } = buyer;
  assert.equal(buyer.user.region, 'south');
  assert.equal((await register('missing-region@example.test', { region: undefined })).status, 400);
  const product = await createProduct('Delivery address validation', 11000, 1);
  await setQuantity(token, product.id, 1);

  for (const body of [undefined, {}, { deliveryAddress: { line1: 'First street, 10' } },
    { deliveryAddress: { region: 'north', line1: '   ' } }, { deliveryAddress: { region: ' ', line1: 'First street, 10' } }]) {
    assert.equal((await request('POST', '/orders', { token, body })).status, 400);
  }
  assert.equal(await stockOf(product.id), 1);
  assert.equal((await request('GET', '/cart', { token })).data.items[0].productId, product.id);

  const order = await checkoutOrder({ token, body: {
    region: 'south', deliveryAddress: { region: '  NORTH  ', line1: '  First street, 10  ' },
  } });
  assert.equal(order.status, 201);
  assert.deepEqual(order.data.deliveryAddress, defaultAddress);
  assert.equal((await request('GET', `/orders/${order.data.id}`, { token: manager.token })).status, 200);
});

test('regional staff cannot read, cancel or fulfill orders in another shipping region', async t => {
  const { token } = buyer;
  const product = await createProduct('Regional payment access', 13000, 3);
  const byRegion = {};
  for (const region of ['north', 'south']) {
    await setQuantity(token, product.id, 1);
    const checkout = await checkoutOrder({ token, body: { deliveryAddress: { region, line1: `${region} street, 2` } } });
    assert.equal(checkout.status, 201);
    const paid = await request('POST', `/orders/${checkout.data.id}/pay`, { token, body: { cardToken: 'tok_visa' } });
    assert.equal(paid.status, 200);
    byRegion[region] = paid.data;
  }
  const north = `/orders/${byRegion.north.id}`;
  const south = `/orders/${byRegion.south.id}`;
  const refund = t.mock.method(payments, 'refundCard');

  for (const staff of [manager, admin]) {
    const scoped = await request('GET', '/orders?region=south', { token: staff.token });
    assert.equal(scoped.status, 200);
    assert.ok(scoped.data.some(order => order.id === byRegion.north.id));
    assert.ok(scoped.data.every(order => order.deliveryAddress.region === 'north'));
    assert.equal((await request('GET', north, { token: staff.token })).status, 200);
    assert.equal((await request('GET', south, { token: staff.token })).status, 404);
    assert.equal((await cancel(south, staff.token)).status, 404);
  }
  assert.equal((await request('POST', `${south}/start-assembly`, { token: admin.token })).status, 404);
  assert.equal((await request('POST', `${south}/deliver`, { token: admin.token })).status, 404);
  assert.equal(refund.mock.callCount(), 0);

  for (const staff of [support, admin]) {
    const paymentsInRegion = await request('GET', '/payments?region=south', { token: staff.token });
    assert.equal(paymentsInRegion.status, 200);
    assert.ok(paymentsInRegion.data.some(payment => payment.orderId === byRegion.north.id));
    assert.ok(paymentsInRegion.data.every(payment => payment.orderId !== byRegion.south.id));
  }
  assert.equal((await cancel(north, support.token)).status, 403);
  const cancelled = await cancel(north, manager.token);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.status, 'cancelled');
  assert.equal(refund.mock.callCount(), 1);
  assert.equal((await noticesFor(byRegion.north.id))[0].recipient, buyer.user.email);

  const buyerOrders = await request('GET', '/orders', { token });
  assert.ok(buyerOrders.data.some(order => order.id === byRegion.north.id));
  assert.ok(buyerOrders.data.some(order => order.id === byRegion.south.id));
  assert.equal((await request('GET', south, { token: otherBuyer.token })).status, 404);
  assert.equal((await cancel(south, token)).status, 200);
  assert.equal(await stockOf(product.id), 3);
});

test('orders without a historical address remain visible to the buyer only', async () => {
  await setQuantity(buyer.token, (await createProduct('Legacy order', 11000, 1)).id, 1);
  const checkout = await checkoutOrder({ token: buyer.token });
  assert.equal(checkout.status, 201);
  const orderId = checkout.data.id;
  await pool.query('UPDATE orders SET delivery_region = NULL, delivery_line1 = NULL WHERE id = $1', [orderId]);
  const path = `/orders/${orderId}`;
  const paid = await request('POST', `${path}/pay`, { token: buyer.token, body: { cardToken: 'tok_visa' } });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.deliveryAddress, null);
  assert.equal((await request('GET', path, { token: admin.token })).status, 404);
  assert.equal((await request('GET', path, { token: manager.token })).status, 404);
  assert.ok((await request('GET', '/payments', { token: support.token })).data.every(payment => payment.orderId !== orderId));
});

test('discounted item returns split across providers and cancellation refunds and restocks only the remainder', async t => {
  const { token } = buyer;
  const first = await createProduct('Refunded units', 10000, 4);
  const second = await createProduct('Other refunded item', 15000, 2);
  await setQuantity(token, first.id, 2);
  await setQuantity(token, second.id, 1);
  const checkout = await checkoutOrder({ token, body: { promoCode: 'SALE20' } });
  assert.equal(checkout.status, 201);
  assert.equal(checkout.data.totalCents, 28000);
  const path = `/orders/${checkout.data.id}`;
  const chargeId = '00000000-0000-4000-8000-000000000101';
  const captureId = '00000000-0000-4000-8000-000000000102';
  t.mock.method(payments, 'chargeCard', () => ({ chargeId }));
  t.mock.method(payments.paypal, 'captureOrder', () => ({ capture: { id: captureId } }));
  assert.equal((await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa', amountCents: 5000 } })).status, 200);
  const paypalOrder = await request('POST', `${path}/paypal/checkout`, { token });
  const paid = await request('POST', `${path}/pay`, { token, body: { method: 'paypal', checkoutId: paypalOrder.data.checkoutId } });
  assert.equal(paid.data.status, 'paid');

  const card = t.mock.method(payments, 'refundCard');
  const paypal = t.mock.method(payments.paypal, 'refundCapture', () => {
    throw new HttpError(502, 'PayPal refund unavailable');
  }, { times: 1 });
  const items = [{ productId: first.id, quantity: 1 }];
  const reason = 'Покупатель вернул часть заказа';
  for (const actor of [buyer, support]) assert.equal((await returnItems(path, actor.token, items)).status, 403);
  assert.equal((await returnItems(path, manager.token, items, 'first-return', reason)).status, 502);
  const pending = await request('GET', path, { token });
  assert.equal(pending.data.returns[0].completed, false);
  assert.equal(pending.data.refundedCents, 5000);
  assert.equal(await stockOf(first.id), 2);
  assert.equal((await cancel(path, token)).status, 409);
  assert.equal((await returnItems(path, manager.token, items, 'another-key', reason)).status, 409);
  const resumedPayPal = t.mock.method(payments.paypal, 'refundCapture');
  const [returned, replay] = await Promise.all([
    returnItems(path, manager.token, items, 'first-return', reason),
    returnItems(path, admin.token, items, 'first-return', reason),
  ]);
  assert.deepEqual(returned, replay);
  assert.equal(returned.status, 200);
  assert.equal(returned.data.status, 'paid');
  assert.equal(returned.data.refundedCents, 8000);
  assert.equal(returned.data.returns[0].completed, true);
  assert.deepEqual(returned.data.returns[0].items, [{ ...items[0], amountCents: 8000 }]);
  assert.equal(returned.data.items.find(item => item.productId === first.id).returnedQuantity, 1);
  assert.deepEqual(card.mock.calls[0].arguments, [chargeId, 5000, 'RUB', reason]);
  const paypalArguments = [captureId, { amount: { currencyCode: 'RUB', value: '30.00' }, noteToPayer: reason }];
  assert.deepEqual(paypal.mock.calls[0].arguments, paypalArguments);
  assert.deepEqual(resumedPayPal.mock.calls[0].arguments, paypalArguments);
  assert.ok(returned.data.payments.every(p => p.refunds[0].returnId === returned.data.returns[0].id));
  assert.equal(await stockOf(first.id), 3);
  assert.equal(await stockOf(second.id), 1);
  assert.equal((await returnItems(path, manager.token, [{ productId: first.id, quantity: 2 }])).status, 409);
  const another = await returnItems(path, admin.token, [{ productId: second.id, quantity: 1 }]);
  assert.equal(another.status, 200);
  assert.equal(another.data.refundedCents, 20000);
  assert.equal(another.data.returns.length, 2);
  assert.equal(await stockOf(second.id), 2);

  const cancelled = await cancel(path, token);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.refundedCents, 28000);
  assert.equal(card.mock.callCount(), 1);
  assert.deepEqual(resumedPayPal.mock.calls.map(call => call.arguments[1].amount.value), ['30.00', '120.00', '80.00']);
  assert.equal(await stockOf(first.id), 4);
  assert.equal(await stockOf(second.id), 2);
  assert.ok((await noticesFor(checkout.data.id))[0].message.includes('80.00 RUB'));
});

test('item returns respect region and the paid balance and round split quantities to the exact discounted total', async () => {
  const { token } = buyer;
  const product = await createProduct('Refund rounding', 103, 3, 'USD');
  await setQuantity(token, product.id, 3);
  const checkout = await checkoutOrder({ token, body: { promoCode: 'SALE20' } });
  assert.equal(checkout.status, 201);
  assert.equal(checkout.data.totalCents, 248);
  const path = `/orders/${checkout.data.id}`;
  const items = [{ productId: product.id, quantity: 1 }];
  assert.equal((await returnItems(path, admin.token, items)).status, 409);
  assert.equal((await returnItems(path, admin.token, [items[0], items[0]])).status, 400);
  assert.equal((await returnItems(path, admin.token, [{ productId: randomUUID(), quantity: 1 }])).status, 409);
  assert.equal((await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa', amountCents: 83 } })).status, 200);
  const [first, competing] = await Promise.all([returnItems(path, manager.token, items), returnItems(path, admin.token, items)]);
  assert.deepEqual([first.status, competing.status].sort(), [200, 409]);
  const accepted = first.status === 200 ? first.data : competing.data;
  assert.equal(accepted.status, 'pending_payment');
  assert.equal(accepted.refundedCents, 83);
  assert.equal(await stockOf(product.id), 1);

  assert.equal((await request('POST', `${path}/pay`, { token, body: { cardToken: 'tok_visa' } })).status, 200);
  assert.equal((await request('POST', `${path}/deliver`, { token: admin.token })).status, 200);
  assert.equal((await returnItems(path, manager.token, items)).status, 200);
  const allReturned = await returnItems(path, manager.token, items);
  assert.equal(allReturned.status, 200);
  assert.equal(allReturned.data.status, 'delivered');
  assert.equal(allReturned.data.refundedCents, 248);
  assert.deepEqual(allReturned.data.returns.map(r => r.amountCents).sort(), [82, 83, 83]);
  assert.equal(await stockOf(product.id), 3);
  assert.equal((await returnItems(path, admin.token, items)).status, 409);

  await setQuantity(token, product.id, 3);
  const otherRegion = await checkoutOrder({ token, body: { deliveryAddress: { region: 'south', line1: 'Second street, 10' } } });
  assert.equal(otherRegion.status, 201);
  for (const staff of [manager, admin]) {
    assert.equal((await returnItems(`/orders/${otherRegion.data.id}`, staff.token, items)).status, 404);
  }
});
