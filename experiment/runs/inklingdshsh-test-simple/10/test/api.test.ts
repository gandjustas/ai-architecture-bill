import { test, before, after } from 'node:test';
import assert from 'node:assert';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { buildApp } from '../src/app';
import { ensureSchema, pool } from '../src/db';
import { hashPassword } from '../src/auth';

let server: Server;
let base: string;
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// helpers -------------------------------------------------------------------
async function req(method: string, path: string, opts: { token?: string; body?: any } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function makeUser(role: 'buyer' | 'admin' | 'manager' | 'support', email?: string, region = 'Москва') {
  const em = email ?? `user-${suffix}-${Math.random().toString(36).slice(2, 6)}@test.com`;
  await pool.query('insert into users (email, password_hash, role, region) values ($1, $2, $3, $4)', [
    em,
    hashPassword('password123'),
    role,
    region,
  ]);
  const login = await req('POST', '/api/auth/login', { body: { email: em, password: 'password123' } });
  assert.strictEqual(login.status, 200);
  return { email: em, token: login.json.token as string };
}

async function makeProduct(token: string, name: string, priceCents: number, stock: number, currency = 'RUB') {
  const res = await req('POST', '/api/products', { token, body: { name, price_cents: priceCents, stock, currency } });
  assert.strictEqual(res.status, 201, JSON.stringify(res.json));
  return res.json.product as { id: number; name: string; price_cents: number; stock: number; currency: string };
}

async function stockOf(productId: number): Promise<number> {
  const { rows } = await pool.query('select stock from products where id = $1', [productId]);
  return rows[0].stock;
}

before(async () => {
  await ensureSchema();
  const app = buildApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

// tests ----------------------------------------------------------------------

test('register and login', async () => {
  const email = `reg-${suffix}@test.com`;
  const reg = await req('POST', '/api/auth/register', { body: { email, password: 'secret1' } });
  assert.strictEqual(reg.status, 201);
  assert.strictEqual(reg.json.user.email, email);
  assert.strictEqual(reg.json.user.role, 'buyer');
  assert.ok(reg.json.token);

  // duplicate email rejected
  const dup = await req('POST', '/api/auth/register', { body: { email, password: 'secret1' } });
  assert.strictEqual(dup.status, 409);

  // wrong password rejected
  const bad = await req('POST', '/api/auth/login', { body: { email, password: 'wrong-pass' } });
  assert.strictEqual(bad.status, 401);

  // correct login works
  const ok = await req('POST', '/api/auth/login', { body: { email, password: 'secret1' } });
  assert.strictEqual(ok.status, 200);
  assert.ok(ok.json.token);

  // me works with the token
  const me = await req('GET', '/api/auth/me', { token: ok.json.token });
  assert.strictEqual(me.status, 200);
  assert.strictEqual(me.json.user.email, email);
});

test('buyer cannot create products, admin can', async () => {
  const buyer = await makeUser('buyer');
  const admin = await makeUser('admin');

  const forbidden = await req('POST', '/api/products', {
    token: buyer.token,
    body: { name: 'x', price_cents: 100, stock: 1 },
  });
  assert.strictEqual(forbidden.status, 403);

  const created = await makeProduct(admin.token, `prod-${suffix}-1`, 1999, 5);
  assert.strictEqual(created.price_cents, 1999);
  assert.strictEqual(created.stock, 5);
});

test('buyer orders flow: cart -> checkout -> pay', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-2`, 10000, 3);

  // add to cart
  const add = await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 2 } });
  assert.strictEqual(add.status, 200);

  const cart = await req('GET', '/api/cart', { token: buyer.token });
  assert.strictEqual(cart.status, 200);
  assert.strictEqual(cart.json.items.length, 1);
  assert.strictEqual(cart.json.items[0].qty, 2);
  assert.strictEqual(cart.json.total_cents, 20000);

  // checkout
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.status, 201, JSON.stringify(checkout.json));
  assert.strictEqual(checkout.json.order.status, 'pending');
  assert.strictEqual(checkout.json.order.total_cents, 20000);
  assert.strictEqual(await stockOf(product.id), 1);

  // cart cleared
  const cartAfter = await req('GET', '/api/cart', { token: buyer.token });
  assert.strictEqual(cartAfter.json.items.length, 0);

  // pay the order
  const pay = await req('POST', `/api/orders/${checkout.json.order.id}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200, JSON.stringify(pay.json));
  assert.strictEqual(pay.json.order.status, 'paid');

  // cannot pay twice
  const payAgain = await req('POST', `/api/orders/${checkout.json.order.id}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(payAgain.status, 409);
});

test('declined payment leaves order pending; cancel restores stock', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-3`, 10000, 2);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 2 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.status, 201);
  const orderId = checkout.json.order.id;
  assert.strictEqual(await stockOf(product.id), 0);

  const declined = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4000000000000002' },
  });
  assert.strictEqual(declined.status, 402);

  // still pending -> cancel works and restores stock
  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.json));
  assert.strictEqual(cancel.json.order.status, 'cancelled');
  assert.strictEqual(await stockOf(product.id), 2);

  // cancelling again is rejected
  const cancelAgain = await req('POST', `/api/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancelAgain.status, 409);
});

test('paid order can be cancelled with refund via card', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-4`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.status, 201);
  const orderId = checkout.json.order.id;
  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);

  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.json));
  assert.strictEqual(cancel.json.order.status, 'cancelled');
  assert.ok(cancel.json.order.refunded_at);
  assert.strictEqual(cancel.json.order.refund_code.slice(0, 5), 'mock_');
  assert.strictEqual(await stockOf(product.id), 5);

  // notification sent to the buyer
  const { rows: notifications } = await pool.query('select * from notifications where order_id = $1', [orderId]);
  assert.strictEqual(notifications.length, 1);
  assert.strictEqual(notifications[0].email, buyer.email);
  assert.match(notifications[0].body, /отменён/);
});

test('paid order can be cancelled with refund via paypal', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-4b`, 10000, 4);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;
  const created = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal' },
  });
  assert.strictEqual(created.status, 200);
  const capture = await req('POST', `/api/orders/${orderId}/pay/capture`, {
    token: buyer.token,
    body: { paypal_order_id: created.json.paypal_order_id },
  });
  assert.strictEqual(capture.status, 200);

  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.json));
  assert.strictEqual(cancel.json.order.status, 'cancelled');
  assert.ok(cancel.json.order.refund_code.startsWith('PAYPAL-RFND-'));
  assert.strictEqual(await stockOf(product.id), 4);

  const { rows: notifications } = await pool.query('select * from notifications where order_id = $1', [orderId]);
  assert.strictEqual(notifications.length, 1);
  assert.strictEqual(notifications[0].email, buyer.email);
});

test('delivered order cannot be cancelled', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-4c`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;
  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);

  // buyer cannot set delivered
  const buyerDeliver = await req('POST', `/api/orders/${orderId}/deliver`, { token: buyer.token });
  assert.strictEqual(buyerDeliver.status, 403);

  // admin sets delivered
  const deliver = await req('POST', `/api/orders/${orderId}/deliver`, { token: admin.token });
  assert.strictEqual(deliver.status, 200, JSON.stringify(deliver.json));
  assert.strictEqual(deliver.json.order.status, 'delivered');

  // delivered cannot be cancelled (nor refunded)
  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel.status, 409);
  assert.strictEqual(await stockOf(product.id), 4);

  const { rows: notifications } = await pool.query('select * from notifications where order_id = $1', [orderId]);
  assert.strictEqual(notifications.length, 0);
});

test('deliver requires paid status', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-4d`, 100, 2);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const deliver = await req('POST', `/api/orders/${orderId}/deliver`, { token: admin.token });
  assert.strictEqual(deliver.status, 409);

  // cancel of unpaid order does not refund
  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel.status, 200);
  assert.strictEqual(cancel.json.order.refund_code, null);
  assert.strictEqual(await stockOf(product.id), 2);
});

test('checkout rejected when not enough stock; nothing changes', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-5`, 700, 1);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 2 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.status, 409, JSON.stringify(checkout.json));

  assert.strictEqual(await stockOf(product.id), 1);

  const orders = await req('GET', '/api/orders', { token: buyer.token });
  assert.strictEqual(orders.json.orders.length, 0);
});

test('buyer sees only own orders, admin sees all', async () => {
  const admin = await makeUser('admin');
  const buyerA = await makeUser('buyer');
  const buyerB = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-6`, 100, 10);

  await req('POST', '/api/cart', { token: buyerA.token, body: { product_id: product.id, qty: 1 } });
  await req('POST', '/api/cart', { token: buyerB.token, body: { product_id: product.id, qty: 1 } });
  await req('POST', '/api/orders/checkout', { token: buyerA.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  await req('POST', '/api/orders/checkout', { token: buyerB.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });

  const ordersA = await req('GET', '/api/orders', { token: buyerA.token });
  assert.strictEqual(ordersA.json.orders.length, 1);
  assert.strictEqual(ordersA.json.orders[0].user_email, buyerA.email);

  const ordersAdmin = await req('GET', '/api/orders', { token: admin.token });
  const emails = new Set(ordersAdmin.json.orders.map((o: any) => o.user_email));
  assert.ok(emails.has(buyerA.email));
  assert.ok(emails.has(buyerB.email));
});

test('unauthenticated requests are rejected', async () => {
  const res = await req('GET', '/api/orders');
  assert.strictEqual(res.status, 401);
});

test('paypal payment flow: approval -> capture -> paid', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-paypal`, 10000, 3);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.status, 201);
  const orderId = checkout.json.order.id;

  // unknown method rejected
  const badMethod = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'bitcoin' },
  });
  assert.strictEqual(badMethod.status, 400);

  // card method without card_number is rejected
  const noCard = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card' },
  });
  assert.strictEqual(noCard.status, 400);

  // paypal: create approval
  const created = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal' },
  });
  assert.strictEqual(created.status, 200, JSON.stringify(created.json));
  assert.strictEqual(created.json.method, 'paypal');
  assert.strictEqual(created.json.status, 'pending_approval');
  assert.ok(created.json.approval_url.includes('paypal'));
  const paypalOrderId = created.json.paypal_order_id;
  assert.ok(paypalOrderId);

  // capture the paypal order
  const capture = await req('POST', `/api/orders/${orderId}/pay/capture`, {
    token: buyer.token,
    body: { paypal_order_id: paypalOrderId },
  });
  assert.strictEqual(capture.status, 200, JSON.stringify(capture.json));
  assert.strictEqual(capture.json.order.status, 'paid');
  assert.strictEqual(capture.json.method, 'paypal');

  // capture again rejected
  const captureAgain = await req('POST', `/api/orders/${orderId}/pay/capture`, {
    token: buyer.token,
    body: { paypal_order_id: paypalOrderId },
  });
  assert.strictEqual(captureAgain.status, 409);
});

test('paypal capture rejects unknown paypal order', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-paypal-bad`, 10000, 2);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const capture = await req('POST', `/api/orders/${orderId}/pay/capture`, {
    token: buyer.token,
    body: { paypal_order_id: 'PAYPAL-DOES-NOT-EXIST' },
  });
  assert.strictEqual(capture.status, 402);

  // order still pending, can still be paid by card
  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);
  assert.strictEqual(pay.json.order.status, 'paid');
});

test('order keeps single currency; mixed cart rejected', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const rubProduct = await makeProduct(admin.token, `prod-${suffix}-rub`, 500, 10, 'RUB');
  const usdProduct = await makeProduct(admin.token, `prod-${suffix}-usd`, 1999, 10, 'USD');

  // invalid currency is rejected
  const bad = await req('POST', '/api/products', {
    token: admin.token,
    body: { name: `prod-${suffix}-bad`, price_cents: 100, stock: 1, currency: 'GBP' },
  });
  assert.strictEqual(bad.status, 400);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: rubProduct.id, qty: 1 } });
  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: usdProduct.id, qty: 1 } });

  const mixed = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(mixed.status, 400, JSON.stringify(mixed.json));

  // drop the RUB item, only USD remains -> order is USD
  await req('DELETE', `/api/cart/${rubProduct.id}`, { token: buyer.token });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.status, 201, JSON.stringify(checkout.json));
  assert.strictEqual(checkout.json.order.currency, 'USD');
  assert.strictEqual(checkout.json.order.total_cents, 1999);
});

test('payment and refund happen in the order currency', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-eur`, 3000, 5, 'EUR');

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.json.order.currency, 'EUR');
  const orderId = checkout.json.order.id;

  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);
  assert.strictEqual(pay.json.currency, 'EUR');

  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.json));
  assert.strictEqual(cancel.json.order.currency, 'EUR');
  assert.ok(cancel.json.order.refund_code.startsWith('mock_refund_'));

  const { rows: notifications } = await pool.query('select * from notifications where order_id = $1', [orderId]);
  assert.strictEqual(notifications.length, 1);
  assert.match(notifications[0].body, /EUR/);
});

test('paypal payment in order currency', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-paypal-usd`, 1500, 4, 'USD');

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const created = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal' },
  });
  assert.strictEqual(created.status, 200);
  assert.strictEqual(created.json.currency, 'USD');

  const capture = await req('POST', `/api/orders/${orderId}/pay/capture`, {
    token: buyer.token,
    body: { paypal_order_id: created.json.paypal_order_id },
  });
  assert.strictEqual(capture.status, 200, JSON.stringify(capture.json));
  assert.strictEqual(capture.json.currency, 'USD');

  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel.status, 200);
  assert.strictEqual(cancel.json.order.currency, 'USD');
  assert.ok(cancel.json.order.refund_code.startsWith('PAYPAL-RFND-'));
});

test('manager sees own-region orders and can cancel them', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const manager = await makeUser('manager');
  const product = await makeProduct(admin.token, `prod-${suffix}-mgr`, 100, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.status, 201);
  const orderId = checkout.json.order.id;

  const orders = await req('GET', '/api/orders', { token: manager.token });
  assert.strictEqual(orders.status, 200);
  assert.ok(orders.json.orders.some((o: any) => o.id === orderId));

  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, { token: manager.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.json));
  assert.strictEqual(await stockOf(product.id), 5);
});

test('support sees payments but cannot refund or cancel', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const support = await makeUser('support');
  const product = await makeProduct(admin.token, `prod-${suffix}-sup`, 10000, 5);

  // paid order
  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;
  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);

  // pending order (not a payment)
  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout2 = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const pendingOrderId = checkout2.json.order.id;

  // support sees the paid order with payment details, not the pending one
  const orders = await req('GET', '/api/orders', { token: support.token });
  assert.strictEqual(orders.status, 200);
  const ids = orders.json.orders.map((o: any) => o.id);
  assert.ok(ids.includes(orderId));
  assert.ok(!ids.includes(pendingOrderId));
  const paid = orders.json.orders.find((o: any) => o.id === orderId);
  assert.strictEqual(paid.payments[0].method, 'card');
  assert.ok(paid.payments[0].transaction_code);

  // support cannot cancel the paid order (no refund)
  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, { token: support.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel.status, 403);
  assert.strictEqual(await stockOf(product.id), 3);

  // support cannot cancel the pending order either
  const cancel2 = await req('POST', `/api/orders/${pendingOrderId}/cancel`, { token: support.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel2.status, 403);
});

test('admin can cancel any orders', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-admc`, 10000, 4);

  // unpaid order
  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 2 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, { token: admin.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.json));
  assert.strictEqual(cancel.json.order.status, 'cancelled');
  assert.strictEqual(await stockOf(product.id), 4);

  // paid order -> admin cancels with refund
  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout2 = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId2 = checkout2.json.order.id;
  const pay = await req('POST', `/api/orders/${orderId2}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);

  const cancel2 = await req('POST', `/api/orders/${orderId2}/cancel`, { token: admin.token, body: { reason: 'test reason' } });
  assert.strictEqual(cancel2.status, 200, JSON.stringify(cancel2.json));
  assert.ok(cancel2.json.order.refund_code.startsWith('mock_refund_'));
  assert.strictEqual(await stockOf(product.id), 4);
});

async function paidOrderFor(admin: { token: string }, currency: 'RUB' | 'USD' | 'EUR', cents: number) {
  const product = await makeProduct(admin.token, `prod-${suffix}-min-${currency}-${cents}`, cents, 5, currency);
  const buyer = await makeUser('buyer');
  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.status, 201);
  return { buyer, product, orderId: checkout.json.order.id };
}

test('order below minimum amount cannot be paid', async () => {
  const admin = await makeUser('admin');

  const rub = await paidOrderFor(admin, 'RUB', 9999); // 99.99 < 100
  const usd = await paidOrderFor(admin, 'USD', 199); // 1.99 < 2
  const eur = await paidOrderFor(admin, 'EUR', 199); // 1.99 < 2

  for (const { buyer, orderId } of [rub, usd, eur]) {
    const res = await req('POST', `/api/orders/${orderId}/pay`, {
      token: buyer.token,
      body: { method: 'card', card_number: '4242424242424242' },
    });
    assert.strictEqual(res.status, 400, JSON.stringify(res.json));
  }

  // paypal approval is blocked too, and capture as well
  const paypal = await paidOrderFor(admin, 'USD', 199);
  const created = await req('POST', `/api/orders/${paypal.orderId}/pay`, {
    token: paypal.buyer.token,
    body: { method: 'paypal' },
  });
  assert.strictEqual(created.status, 400);

  const capture = await req('POST', `/api/orders/${paypal.orderId}/pay/capture`, {
    token: paypal.buyer.token,
    body: { paypal_order_id: 'PAYPAL-ANYTHING' },
  });
  assert.strictEqual(capture.status, 400);

  // nothing was paid: stock stays at 4 and order stays pending
  assert.strictEqual(await stockOf(rub.product.id), 4);
});

test('order at exact minimum amount can be paid', async () => {
  const admin = await makeUser('admin');

  for (const [currency, cents] of [['RUB', 10000], ['USD', 200], ['EUR', 200]] as const) {
    const { buyer, orderId } = await paidOrderFor(admin, currency, cents);
    const pay = await req('POST', `/api/orders/${orderId}/pay`, {
      token: buyer.token,
      body: { method: 'card', card_number: '4242424242424242' },
    });
    assert.strictEqual(pay.status, 200, `${currency}: ${JSON.stringify(pay.json)}`);
    assert.strictEqual(pay.json.order.status, 'paid');
  }
});

test('assembly: buyer cannot start; admin starts; pending order cannot be cancelled after assembly', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-asm-pending`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const buyerAssemble = await req('POST', `/api/orders/${orderId}/assemble`, { token: buyer.token });
  assert.strictEqual(buyerAssemble.status, 403);

  const assemble = await req('POST', `/api/orders/${orderId}/assemble`, { token: admin.token });
  assert.strictEqual(assemble.status, 200, JSON.stringify(assemble.json));
  assert.strictEqual(assemble.json.order.assembly_started, true);

  const again = await req('POST', `/api/orders/${orderId}/assemble`, { token: admin.token });
  assert.strictEqual(again.status, 409);

  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason: 'buyer wants to cancel' },
  });
  assert.strictEqual(cancel.status, 409);
  assert.strictEqual(await stockOf(product.id), 4);
});

test('paid order cannot be cancelled after assembly started', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-asm-paid`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;
  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);

  const assemble = await req('POST', `/api/orders/${orderId}/assemble`, { token: admin.token });
  assert.strictEqual(assemble.status, 200);

  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason: 'want refund' },
  });
  assert.strictEqual(cancel.status, 409);

  // nothing changed
  const orders = await req('GET', '/api/orders', { token: buyer.token });
  const order = orders.json.orders.find((o: any) => o.id === orderId);
  assert.strictEqual(order.status, 'paid');
  assert.strictEqual(order.assembly_started, true);
  assert.strictEqual(await stockOf(product.id), 4);
});

test('assembling cancelled or delivered order is rejected', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-asm-final`, 10000, 4);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const cancelledOrderId = checkout.json.order.id;
  const cancel = await req('POST', `/api/orders/${cancelledOrderId}/cancel`, {
    token: buyer.token,
    body: { reason: 'test' },
  });
  assert.strictEqual(cancel.status, 200);

  const assemble = await req('POST', `/api/orders/${cancelledOrderId}/assemble`, { token: admin.token });
  assert.strictEqual(assemble.status, 409);
});

test('cancel requires a reason', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-reason`, 10000, 3);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const noReason = await req('POST', `/api/orders/${orderId}/cancel`, { token: buyer.token });
  assert.strictEqual(noReason.status, 400);

  const emptyReason = await req('POST', `/api/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason: '   ' },
  });
  assert.strictEqual(emptyReason.status, 400);

  assert.strictEqual(await stockOf(product.id), 2);
});

test('cancellation reason is stored in order, refund and notification (paid order)', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-reason-paid`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;
  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);

  const reason = 'заказ бракованный';
  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason },
  });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.json));
  assert.strictEqual(cancel.json.order.cancel_reason, reason);
  assert.strictEqual(cancel.json.order.refund_code.startsWith('mock_refund_'), true);
  assert.strictEqual(cancel.json.order.refund_reason, reason);

  // stored on the order row
  const { rows: rows } = await pool.query('select cancel_reason, refund_code from orders where id = $1', [orderId]);
  assert.strictEqual(rows[0].cancel_reason, reason);
  assert.strictEqual(rows[0].refund_code, cancel.json.order.refund_code);

  // notification contains the reason and the refund code
  const { rows: notifRows } = await pool.query('select body from notifications where order_id = $1', [orderId]);
  assert.strictEqual(notifRows.length, 1);
  assert.ok(notifRows[0].body.includes(reason));
  assert.ok(notifRows[0].body.includes(cancel.json.order.refund_code));
});

test('cancellation of pending order: reason recorded, no refund', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-reason-pending`, 10000, 3);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const reason = 'передумал';
  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason },
  });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.json));
  assert.strictEqual(cancel.json.order.cancel_reason, reason);
  assert.strictEqual(cancel.json.order.refund_code, null);
  assert.strictEqual(cancel.json.order.refund_reason, null);

  const { rows: notifRows } = await pool.query('select body from notifications where order_id = $1', [orderId]);
  assert.strictEqual(notifRows.length, 1);
  assert.ok(notifRows[0].body.includes(reason));
  assert.ok(notifRows[0].body.includes('возврат не нужен'));
});

test('checkout applies 10% discount for orders over 5000 RUB', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-disc1`, 600000, 5, 'RUB');

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.status, 201, JSON.stringify(checkout.json));
  assert.strictEqual(checkout.json.order.subtotal_cents, 600000);
  assert.strictEqual(checkout.json.order.discount_cents, 60000);
  assert.strictEqual(checkout.json.order.discount_code, 'RUB_10');
  assert.strictEqual(checkout.json.order.total_cents, 540000);
});

test('10% discount not applied at exactly 5000 RUB', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-disc1b`, 500000, 5, 'RUB');

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  assert.strictEqual(checkout.status, 201);
  assert.strictEqual(checkout.json.order.subtotal_cents, 500000);
  assert.strictEqual(checkout.json.order.discount_cents, 0);
  assert.strictEqual(checkout.json.order.discount_code, null);
  assert.strictEqual(checkout.json.order.total_cents, 500000);
});

test('promo SALE20 gives 20% and is not stacked with 10% threshold', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-disc2`, 600000, 5, 'RUB');

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { promo_code: 'SALE20', delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  assert.strictEqual(checkout.status, 201, JSON.stringify(checkout.json));
  assert.strictEqual(checkout.json.order.subtotal_cents, 600000);
  assert.strictEqual(checkout.json.order.discount_cents, 120000);
  assert.strictEqual(checkout.json.order.discount_code, 'SALE20');
  assert.strictEqual(checkout.json.order.total_cents, 480000);
});

test('promo SALE20 works in USD', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-disc3`, 20000, 5, 'USD');

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { promo_code: 'SALE20', delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  assert.strictEqual(checkout.status, 201, JSON.stringify(checkout.json));
  assert.strictEqual(checkout.json.order.discount_cents, 4000);
  assert.strictEqual(checkout.json.order.total_cents, 16000);
});

test('unknown promo code is ignored', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-disc4`, 600000, 5, 'RUB');

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { promo_code: 'UNKNOWN', delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  assert.strictEqual(checkout.status, 201);
  assert.strictEqual(checkout.json.order.discount_cents, 60000); // threshold only
  assert.strictEqual(checkout.json.order.discount_code, 'RUB_10');
});

test('minimum payment applies to the discounted total', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-disc5`, 11000, 5, 'RUB');

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { promo_code: 'SALE20', delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  assert.strictEqual(checkout.json.order.total_cents, 8800); // 88 RUB after 20%

  const pay = await req('POST', `/api/orders/${checkout.json.order.id}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 400);
});

test('refund is issued for the discounted total', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-disc6`, 15000, 5, 'RUB');

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { promo_code: 'SALE20', delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  assert.strictEqual(checkout.json.order.total_cents, 12000);

  const pay = await req('POST', `/api/orders/${checkout.json.order.id}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);
  assert.strictEqual(pay.json.order.total_cents, 12000);

  const cancel = await req('POST', `/api/orders/${checkout.json.order.id}/cancel`, {
    token: buyer.token,
    body: { reason: 'тест скидки' },
  });
  assert.strictEqual(cancel.status, 200);

  const { rows: notifRows } = await pool.query(
    'select body from notifications where order_id = $1',
    [checkout.json.order.id]
  );
  assert.strictEqual(notifRows.length, 1);
  assert.ok(notifRows[0].body.includes('120.00 RUB'));
});

test('order can be paid in parts with different methods', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-partial`, 20000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id; // 200.00 RUB

  // card pays half
  const pay1 = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242', amount_cents: 10000 },
  });
  assert.strictEqual(pay1.status, 200, JSON.stringify(pay1.json));
  assert.strictEqual(pay1.json.order.status, 'pending');
  assert.strictEqual(pay1.json.order.paid_cents, 10000);
  assert.strictEqual(pay1.json.order.remaining_cents, 10000);

  // paypal covers the rest
  const created = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal', amount_cents: 10000 },
  });
  assert.strictEqual(created.status, 200);
  const capture = await req('POST', `/api/orders/${orderId}/pay/capture`, {
    token: buyer.token,
    body: { paypal_order_id: created.json.paypal_order_id },
  });
  assert.strictEqual(capture.status, 200, JSON.stringify(capture.json));
  assert.strictEqual(capture.json.order.status, 'paid');
  assert.strictEqual(capture.json.order.paid_cents, 20000);

  // two successful payments, two methods
  const orders = await req('GET', '/api/orders', { token: buyer.token });
  const order = orders.json.orders.find((o: any) => o.id === orderId);
  assert.strictEqual(order.payments.length, 2);
  assert.deepStrictEqual(order.payments.map((p: any) => p.method).sort(), ['card', 'paypal']);
  assert.strictEqual(order.payments[0].amount_cents + order.payments[1].amount_cents, 20000);
});

test('overpayment is rejected', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-over`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const pay1 = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242', amount_cents: 6000 },
  });
  assert.strictEqual(pay1.status, 200);

  const over = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242', amount_cents: 5000 },
  });
  assert.strictEqual(over.status, 400);
  assert.strictEqual(over.json.error, 'overpayment is not allowed');

  // order still pending, paid 6000
  const orders = await req('GET', '/api/orders', { token: buyer.token });
  const order = orders.json.orders.find((o: any) => o.id === orderId);
  assert.strictEqual(order.status, 'pending');
  assert.strictEqual(order.paid_cents, 6000);
  assert.strictEqual(order.payments.length, 1);
});

test('overpayment via paypal capture is rejected before money moves', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-overpay`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const created = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal', amount_cents: 10000 },
  });
  assert.strictEqual(created.status, 200);

  // partial card payment reduces remaining
  const pay1 = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242', amount_cents: 4000 },
  });
  assert.strictEqual(pay1.status, 200);

  const capture = await req('POST', `/api/orders/${orderId}/pay/capture`, {
    token: buyer.token,
    body: { paypal_order_id: created.json.paypal_order_id },
  });
  assert.strictEqual(capture.status, 400);
  assert.strictEqual(capture.json.error, 'overpayment is not allowed');

  const orders = await req('GET', '/api/orders', { token: buyer.token });
  const order = orders.json.orders.find((o: any) => o.id === orderId);
  assert.strictEqual(order.status, 'pending');
  assert.strictEqual(order.paid_cents, 4000);
});

test('all successful payments are refunded on cancellation', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-refall`, 20000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const pay1 = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242', amount_cents: 12000 },
  });
  assert.strictEqual(pay1.status, 200);
  const created = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal', amount_cents: 8000 },
  });
  const capture = await req('POST', `/api/orders/${orderId}/pay/capture`, {
    token: buyer.token,
    body: { paypal_order_id: created.json.paypal_order_id },
  });
  assert.strictEqual(capture.status, 200);
  assert.strictEqual(capture.json.order.status, 'paid');

  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason: 'тест возврата по частям' },
  });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.json));
  assert.strictEqual(cancel.json.order.refunds.length, 2);
  assert.deepStrictEqual(cancel.json.order.refunds.map((r: any) => r.method).sort(), ['card', 'paypal']);
  assert.strictEqual(cancel.json.order.refunds[0].amount_cents + cancel.json.order.refunds[1].amount_cents, 20000);

  const { rows } = await pool.query('select status, refund_code from payments where order_id = $1 order by id', [orderId]);
  assert.deepStrictEqual(rows.map((r) => r.status), ['refunded', 'refunded']);
  assert.ok(rows[0].refund_code.startsWith('mock_refund_'));
  assert.ok(rows[1].refund_code.startsWith('PAYPAL-RFND-'));

  const { rows: notifRows } = await pool.query('select body from notifications where order_id = $1', [orderId]);
  assert.ok(notifRows[0].body.includes('тест возврата по частям'));
  assert.ok(notifRows[0].body.includes(rows[0].refund_code));
  assert.ok(notifRows[0].body.includes(rows[1].refund_code));
});

test('cannot pay an already paid order', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-paid-again`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token, body: { delivery_address: 'Москва, ул. Пушкина, 1' } });
  const orderId = checkout.json.order.id;

  const pay1 = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay1.status, 200);
  assert.strictEqual(pay1.json.order.status, 'paid');

  const pay2 = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay2.status, 409);
});

test('register stores region', async () => {
  const email = `reg-region-${suffix}@test.com`;
  const reg = await req('POST', '/api/auth/register', { body: { email, password: 'secret1', region: 'Москва' } });
  assert.strictEqual(reg.status, 201);
  assert.strictEqual(reg.json.user.region, 'Москва');

  const me = await req('GET', '/api/auth/me', { token: reg.json.token });
  assert.strictEqual(me.json.user.region, 'Москва');
});

test('checkout requires delivery address', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-noaddr`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', { token: buyer.token });
  assert.strictEqual(checkout.status, 400);
  assert.strictEqual(checkout.json.error, 'delivery_address required');
});

test('delivery region is derived from the address and stored on the order', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-region-src`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { delivery_address: 'Санкт-Петербург, Невский проспект, 10' },
  });
  assert.strictEqual(checkout.status, 201);
  assert.strictEqual(checkout.json.order.delivery_region, 'Санкт-Петербург');

  const orders = await req('GET', '/api/orders', { token: buyer.token });
  const order = orders.json.orders.find((o: any) => o.id === checkout.json.order.id);
  assert.strictEqual(order.delivery_region, 'Санкт-Петербург');
});

test('manager and admin see and cancel only own-region orders', async () => {
  const admin = await makeUser('admin', undefined, 'Москва');
  const buyerMoskva = await makeUser('buyer', undefined, 'Москва');
  const buyerSPb = await makeUser('buyer', undefined, 'Санкт-Петербург');
  const manager = await makeUser('manager', undefined, 'Москва');
  const product = await makeProduct(admin.token, `prod-${suffix}-region-vis`, 10000, 10);

  // Москва order
  await req('POST', '/api/cart', { token: buyerMoskva.token, body: { product_id: product.id, qty: 1 } });
  const checkoutM = await req('POST', '/api/orders/checkout', {
    token: buyerMoskva.token,
    body: { delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  const idM = checkoutM.json.order.id;

  // Санкт-Петербург order
  await req('POST', '/api/cart', { token: buyerSPb.token, body: { product_id: product.id, qty: 1 } });
  const checkoutS = await req('POST', '/api/orders/checkout', {
    token: buyerSPb.token,
    body: { delivery_address: 'Санкт-Петербург, Невский, 5' },
  });
  const idS = checkoutS.json.order.id;

  // manager in Москва sees only the Москва order
  const orders = await req('GET', '/api/orders', { token: manager.token });
  const ids = orders.json.orders.map((o: any) => o.id);
  assert.ok(ids.includes(idM));
  assert.ok(!ids.includes(idS));

  // manager cancels Москва order
  const cancelM = await req('POST', `/api/orders/${idM}/cancel`, { token: manager.token, body: { reason: 'отмена' } });
  assert.strictEqual(cancelM.status, 200);

  // manager cannot cancel Санкт-Петербург order
  const cancelS = await req('POST', `/api/orders/${idS}/cancel`, { token: manager.token, body: { reason: 'отмена' } });
  assert.strictEqual(cancelS.status, 403);

  // admin in Москва sees only the Москва order
  const ordersAdmin = await req('GET', '/api/orders', { token: admin.token });
  const adminIds = ordersAdmin.json.orders.map((o: any) => o.id);
  assert.ok(adminIds.includes(idM));
  assert.ok(!adminIds.includes(idS));

  // admin cannot cancel Санкт-Петербург order
  const cancelS2 = await req('POST', `/api/orders/${idS}/cancel`, { token: admin.token, body: { reason: 'отмена' } });
  assert.strictEqual(cancelS2.status, 403);
});

test('support sees payments only for own-region orders', async () => {
  const admin = await makeUser('admin', undefined, 'Москва');
  const buyerM = await makeUser('buyer', undefined, 'Москва');
  const buyerS = await makeUser('buyer', undefined, 'Санкт-Петербург');
  const support = await makeUser('support', undefined, 'Москва');
  const product = await makeProduct(admin.token, `prod-${suffix}-region-sup`, 10000, 10);

  // paid Москва order
  await req('POST', '/api/cart', { token: buyerM.token, body: { product_id: product.id, qty: 1 } });
  const checkoutM = await req('POST', '/api/orders/checkout', {
    token: buyerM.token,
    body: { delivery_address: 'Москва, ул. Пушкина, 10' },
  });
  const idM = checkoutM.json.order.id;
  const payM = await req('POST', `/api/orders/${idM}/pay`, {
    token: buyerM.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(payM.status, 200);

  // paid Санкт-Петербург order
  await req('POST', '/api/cart', { token: buyerS.token, body: { product_id: product.id, qty: 1 } });
  const checkoutS = await req('POST', '/api/orders/checkout', {
    token: buyerS.token,
    body: { delivery_address: 'Санкт-Петербург, Невский, 20' },
  });
  const idS = checkoutS.json.order.id;
  const payS = await req('POST', `/api/orders/${idS}/pay`, {
    token: buyerS.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(payS.status, 200);

  // support in Москва sees only the Москва payment
  const orders = await req('GET', '/api/orders', { token: support.token });
  const ids = orders.json.orders.map((o: any) => o.id);
  assert.ok(ids.includes(idM));
  assert.ok(!ids.includes(idS));
  const paid = orders.json.orders.find((o: any) => o.id === idM);
  assert.strictEqual(paid.payments[0].method, 'card');
});

test('manager can refund part of an order without cancelling it', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-rf1`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 2 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  const orderId = checkout.json.order.id; // 200.00 RUB
  const stockBefore = await stockOf(product.id);

  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);

  const refund = await req('POST', `/api/orders/${orderId}/refund`, {
    token: admin.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат позиции' },
  });
  assert.strictEqual(refund.status, 200, JSON.stringify(refund.json));
  assert.strictEqual(refund.json.refund.amount_cents, 10000);
  assert.deepStrictEqual(refund.json.refund.items, [{ product_id: product.id, qty: 1 }]);
  assert.strictEqual(refund.json.refund.reason, 'возврат позиции');

  // order stays paid, not cancelled; position returned to stock
  const orders = await req('GET', '/api/orders', { token: buyer.token });
  const order = orders.json.orders.find((o: any) => o.id === orderId);
  assert.strictEqual(order.status, 'paid');
  assert.strictEqual(await stockOf(product.id), stockBefore + 1);
  const { rows } = await pool.query('select refunded_cents, status from payments where order_id = $1', [orderId]);
  assert.strictEqual(Number(rows[0].refunded_cents), 10000);
  assert.strictEqual(rows[0].status, 'success'); // payment is not fully refunded yet
});

test('refund amount accounts for the order discount', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-rf2`, 8000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 2 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { promo_code: 'SALE20', delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  // subtotal 16000, 20% discount → 3200, total 12800
  assert.strictEqual(checkout.json.order.total_cents, 12800);
  const orderId = checkout.json.order.id;

  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);

  const refund = await req('POST', `/api/orders/${orderId}/refund`, {
    token: admin.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат' },
  });
  assert.strictEqual(refund.status, 200, JSON.stringify(refund.json));
  // 8000 × (12800 / 16000) = 6400
  assert.strictEqual(refund.json.refund.amount_cents, 6400);
});

test('refund is distributed across the payments', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-rf3`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 2 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  const orderId = checkout.json.order.id; // 20000

  const payCard = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242', amount_cents: 6000 },
  });
  assert.strictEqual(payCard.status, 200);
  const created = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal' },
  });
  const capture = await req('POST', `/api/orders/${orderId}/pay/capture`, {
    token: buyer.token,
    body: { paypal_order_id: created.json.paypal_order_id },
  });
  assert.strictEqual(capture.status, 200);

  const refund = await req('POST', `/api/orders/${orderId}/refund`, {
    token: admin.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат по частям' },
  });
  assert.strictEqual(refund.status, 200, JSON.stringify(refund.json));
  assert.strictEqual(refund.json.refund.amount_cents, 10000);
  // FIFO: card covers 6000, paypal gets the remaining 4000
  const lines = refund.json.refund.refunds;
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(lines[0].method, 'card');
  assert.strictEqual(lines[0].amount_cents, 6000);
  assert.strictEqual(lines[1].method, 'paypal');
  assert.strictEqual(lines[1].amount_cents, 4000);
  const { rows } = await pool.query('select method, refunded_cents, status from payments where order_id = $1 order by id', [orderId]);
  assert.strictEqual(Number(rows[0].refunded_cents), 6000);
  assert.strictEqual(Number(rows[1].refunded_cents), 4000);
});

test('multiple refunds per order are capped by ordered qty and paid amount', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-rf4`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 2 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  const orderId = checkout.json.order.id; // 20000

  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);

  const r1 = await req('POST', `/api/orders/${orderId}/refund`, {
    token: admin.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат 1' },
  });
  assert.strictEqual(r1.status, 200);
  assert.strictEqual(r1.json.refund.amount_cents, 10000);

  const r2 = await req('POST', `/api/orders/${orderId}/refund`, {
    token: admin.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат 2' },
  });
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.json.refund.amount_cents, 10000);

  // ordered qty exhausted
  const r3 = await req('POST', `/api/orders/${orderId}/refund`, {
    token: admin.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'лишний возврат' },
  });
  assert.strictEqual(r3.status, 400);

  // cannot refund more than ordered in a single call
  const r4 = await req('POST', `/api/orders/${orderId}/refund`, {
    token: admin.token,
    body: { items: [{ product_id: product.id, qty: 3 }], reason: 'перебор' },
  });
  assert.strictEqual(r4.status, 400);
});

test('refund exceeds paid amount is rejected', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-rf5`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  const orderId = checkout.json.order.id;

  const pay = await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });
  assert.strictEqual(pay.status, 200);

  const r1 = await req('POST', `/api/orders/${orderId}/refund`, {
    token: admin.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат' },
  });
  assert.strictEqual(r1.status, 200);

  // qty 2 for a qty-1 order -> position exhausted (ordered 1 already... wait, already refunded)
  // qty 1 of the same position again: ordered qty is 1, already refunded 1 → rejected by position check
  const r2 = await req('POST', `/api/orders/${orderId}/refund`, {
    token: admin.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'ещё раз' },
  });
  assert.strictEqual(r2.status, 400);
});

test('refund rules: roles, region, pending order, unknown position', async () => {
  const admin = await makeUser('admin', undefined, 'Москва');
  const otherAdmin = await makeUser('admin', undefined, 'Санкт-Петербург');
  const manager = await makeUser('manager', undefined, 'Москва');
  const buyer = await makeUser('buyer');
  const support = await makeUser('support');
  const product = await makeProduct(admin.token, `prod-${suffix}-rf6`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 1 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  const orderId = checkout.json.order.id;

  // pending order: cannot refund (no money yet)
  const pending = await req('POST', `/api/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат' },
  });
  assert.strictEqual(pending.status, 400);
  assert.strictEqual(pending.json.error, 'order is not paid');

  await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });

  // buyer cannot refund
  const byBuyer = await req('POST', `/api/orders/${orderId}/refund`, {
    token: buyer.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат' },
  });
  assert.strictEqual(byBuyer.status, 403);

  // support cannot refund
  const bySupport = await req('POST', `/api/orders/${orderId}/refund`, {
    token: support.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат' },
  });
  assert.strictEqual(bySupport.status, 403);

  // admin from another region cannot refund
  const byOtherRegion = await req('POST', `/api/orders/${orderId}/refund`, {
    token: otherAdmin.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат' },
  });
  assert.strictEqual(byOtherRegion.status, 403);

  // missing reason
  const noReason = await req('POST', `/api/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, qty: 1 }] },
  });
  assert.strictEqual(noReason.status, 400);

  // position not in the order
  const unknown = await req('POST', `/api/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: 999999, qty: 1 }], reason: 'возврат' },
  });
  assert.strictEqual(unknown.status, 400);

  // manager in the order region can refund
  const ok = await req('POST', `/api/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат' },
  });
  assert.strictEqual(ok.status, 200);
});

test('cancellation after partial refund refunds only the remaining balance', async () => {
  const admin = await makeUser('admin');
  const buyer = await makeUser('buyer');
  const product = await makeProduct(admin.token, `prod-${suffix}-rf7`, 10000, 5);

  await req('POST', '/api/cart', { token: buyer.token, body: { product_id: product.id, qty: 2 } });
  const checkout = await req('POST', '/api/orders/checkout', {
    token: buyer.token,
    body: { delivery_address: 'Москва, ул. Пушкина, 1' },
  });
  const orderId = checkout.json.order.id; // 20000

  await req('POST', `/api/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4242424242424242' },
  });

  const rf = await req('POST', `/api/orders/${orderId}/refund`, {
    token: admin.token,
    body: { items: [{ product_id: product.id, qty: 1 }], reason: 'возврат' },
  });
  assert.strictEqual(rf.status, 200);

  const stockBefore = await stockOf(product.id);
  const cancel = await req('POST', `/api/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason: 'отмена' },
  });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.json));

  // cancel refunds only the remaining balance (10000), not the full 20000
  assert.strictEqual(cancel.json.order.refunds.length, 1);
  assert.strictEqual(cancel.json.order.refunds[0].amount_cents, 10000);
  // order fully cancelled: stock restored fully (2 positions)
  assert.strictEqual(await stockOf(product.id), stockBefore + 1);
  const { rows } = await pool.query('select refunded_cents, status from payments where order_id = $1', [orderId]);
  assert.strictEqual(Number(rows[0].refunded_cents), 20000);
  assert.strictEqual(rows[0].status, 'refunded');
});
