import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { app, pool, initDb, paypal, cardGateway, sentNotifications } from '../src/app';

let server: Server;
let base = '';

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function customer(email: string) {
  const reg = await call('POST', '/auth/register', { email, password: 'secret123' });
  assert.equal(reg.status, 201);
  const login = await call('POST', '/auth/login', { email, password: 'secret123' });
  return login.body.token as string;
}

async function stock(productId: number) {
  const r = await pool.query('SELECT stock FROM products WHERE id = $1', [productId]);
  return r.rows[0].stock;
}

const goodCard = { method: 'card', cardNumber: '4242424242424242', expMonth: 12, expYear: 2099, cvc: '123' };
let adminToken = '';

before(async () => {
  await pool.query('DROP TABLE IF EXISTS order_items, orders, cart_items, products, sessions, users CASCADE');
  process.env.ADMIN_EMAIL = 'admin@shop.test';
  process.env.ADMIN_PASSWORD = 'admin123';
  await initDb();
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await call('POST', '/auth/login', { email: 'admin@shop.test', password: 'admin123' });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, 'admin');
  adminToken = login.body.token;
});

after(async () => {
  server.close();
  await pool.end();
});

async function product(price: number, stockCount: number) {
  const r = await call('POST', '/products', { name: 'Товар', price, stock: stockCount }, adminToken);
  assert.equal(r.status, 201);
  return r.body.id as number;
}

test('регистрация и вход', async () => {
  const reg = await call('POST', '/auth/register', { email: 'u1@shop.test', password: 'secret123' });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.role, 'customer');

  const dup = await call('POST', '/auth/register', { email: 'u1@shop.test', password: 'secret123' });
  assert.equal(dup.status, 409);

  const bad = await call('POST', '/auth/login', { email: 'u1@shop.test', password: 'wrong-pass' });
  assert.equal(bad.status, 401);

  const ok = await call('POST', '/auth/login', { email: 'u1@shop.test', password: 'secret123' });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.token);

  assert.equal((await call('GET', '/cart')).status, 401);
  assert.equal((await call('GET', '/cart', undefined, ok.body.token)).status, 200);
});

test('каталог: управляет только администратор, цены в копейках', async () => {
  const token = await customer('u2@shop.test');
  const forbidden = await call('POST', '/products', { name: 'X', price: 100, stock: 1 }, token);
  assert.equal(forbidden.status, 403);

  const bad = await call('POST', '/products', { name: 'X', price: 10.5, stock: 1 }, adminToken);
  assert.equal(bad.status, 400);

  const id = await product(12999, 5);
  const upd = await call('PATCH', `/products/${id}`, { stock: 7 }, adminToken);
  assert.equal(upd.status, 200);
  assert.deepEqual(upd.body, { id, name: 'Товар', price: 12999, stock: 7 });

  const list = await call('GET', '/products');
  assert.ok(list.body.some((p: any) => p.id === id && p.price === 12999 && p.stock === 7));
});

test('корзина', async () => {
  const token = await customer('u3@shop.test');
  const a = await product(1000, 10);
  const b = await product(250, 10);

  assert.equal((await call('PUT', `/cart/${a}`, { quantity: 2 }, token)).status, 204);
  assert.equal((await call('PUT', `/cart/${b}`, { quantity: 3 }, token)).status, 204);
  assert.equal((await call('PUT', `/cart/999999`, { quantity: 1 }, token)).status, 404);
  assert.equal((await call('PUT', `/cart/${a}`, { quantity: -1 }, token)).status, 400);

  let cart = await call('GET', '/cart', undefined, token);
  assert.equal(cart.body.items.length, 2);
  assert.equal(cart.body.total, 2 * 1000 + 3 * 250);

  await call('PUT', `/cart/${b}`, { quantity: 0 }, token);
  await call('PUT', `/cart/${a}`, { quantity: 5 }, token);
  cart = await call('GET', '/cart', undefined, token);
  assert.deepEqual(cart.body.items.map((i: any) => [i.productId, i.quantity]), [[a, 5]]);

  await call('DELETE', `/cart/${a}`, undefined, token);
  cart = await call('GET', '/cart', undefined, token);
  assert.equal(cart.body.items.length, 0);
});

test('оформление заказа списывает остатки и очищает корзину', async () => {
  const token = await customer('u4@shop.test');
  const a = await product(1500, 5);
  const b = await product(99, 3);
  await call('PUT', `/cart/${a}`, { quantity: 2 }, token);
  await call('PUT', `/cart/${b}`, { quantity: 3 }, token);

  const order = await call('POST', '/orders', undefined, token);
  assert.equal(order.status, 201);
  assert.equal(order.body.status, 'new');
  assert.equal(order.body.total, 2 * 1500 + 3 * 99);
  assert.equal(order.body.items.length, 2);
  assert.equal(await stock(a), 3);
  assert.equal(await stock(b), 0);

  const cart = await call('GET', '/cart', undefined, token);
  assert.equal(cart.body.items.length, 0);

  assert.equal((await call('POST', '/orders', undefined, token)).status, 400);
});

test('заказ не оформляется, если товара не хватает', async () => {
  const token = await customer('u5@shop.test');
  const a = await product(100, 2);
  const b = await product(100, 10);
  await call('PUT', `/cart/${a}`, { quantity: 3 }, token);
  await call('PUT', `/cart/${b}`, { quantity: 1 }, token);

  const r = await call('POST', '/orders', undefined, token);
  assert.equal(r.status, 409);
  assert.equal(r.body.products[0].productId, a);
  assert.equal(await stock(a), 2);
  assert.equal(await stock(b), 10);
  assert.equal((await call('GET', '/cart', undefined, token)).body.items.length, 2);
});

test('параллельные заказы не уводят остаток в минус', async () => {
  const a = await product(100, 1);
  const t1 = await customer('race1@shop.test');
  const t2 = await customer('race2@shop.test');
  await call('PUT', `/cart/${a}`, { quantity: 1 }, t1);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, t2);
  const results = await Promise.all([call('POST', '/orders', undefined, t1), call('POST', '/orders', undefined, t2)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await stock(a), 0);
});

test('оплата заказа картой', async () => {
  const token = await customer('u6@shop.test');
  const other = await customer('u6other@shop.test');
  const a = await product(5000, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', undefined, token)).body;

  const invalid = await call('POST', `/orders/${order.id}/pay`, { ...goodCard, cardNumber: '123' }, token);
  assert.equal(invalid.status, 400);

  const expired = await call('POST', `/orders/${order.id}/pay`, { ...goodCard, expYear: 2001 }, token);
  assert.equal(expired.status, 400);

  const declined = await call('POST', `/orders/${order.id}/pay`, { ...goodCard, cardNumber: '4000000000000002' }, token);
  assert.equal(declined.status, 402);
  assert.equal((await call('GET', `/orders/${order.id}`, undefined, token)).body.status, 'new');

  const foreign = await call('POST', `/orders/${order.id}/pay`, goodCard, other);
  assert.equal(foreign.status, 404);

  const paid = await call('POST', `/orders/${order.id}/pay`, goodCard, token);
  assert.equal(paid.status, 200);
  assert.equal(paid.body.status, 'paid');
  assert.ok(paid.body.paidAt);

  const again = await call('POST', `/orders/${order.id}/pay`, goodCard, token);
  assert.equal(again.status, 409);
});

test('отмена неоплаченного заказа возвращает остатки', async () => {
  const token = await customer('u7@shop.test');
  const a = await product(700, 4);
  await call('PUT', `/cart/${a}`, { quantity: 3 }, token);
  const order = (await call('POST', '/orders', undefined, token)).body;
  assert.equal(await stock(a), 1);

  const cancelled = await call('POST', `/orders/${order.id}/cancel`, undefined, token);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'cancelled');
  assert.equal(await stock(a), 4);

  // Повторная отмена не возвращает остатки ещё раз, оплатить отменённый нельзя.
  assert.equal((await call('POST', `/orders/${order.id}/cancel`, undefined, token)).status, 409);
  assert.equal(await stock(a), 4);
  assert.equal((await call('POST', `/orders/${order.id}/pay`, goodCard, token)).status, 409);
});

test('покупатель видит только свои заказы, администратор — все', async () => {
  const t1 = await customer('v1@shop.test');
  const t2 = await customer('v2@shop.test');
  const a = await product(100, 10);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, t1);
  const o1 = (await call('POST', '/orders', undefined, t1)).body;
  await call('PUT', `/cart/${a}`, { quantity: 1 }, t2);
  const o2 = (await call('POST', '/orders', undefined, t2)).body;

  const list1 = (await call('GET', '/orders', undefined, t1)).body;
  assert.deepEqual(list1.map((o: any) => o.id), [o1.id]);

  assert.equal((await call('GET', `/orders/${o2.id}`, undefined, t1)).status, 404);
  assert.equal((await call('POST', `/orders/${o2.id}/cancel`, undefined, t1)).status, 404);

  const all = (await call('GET', '/orders', undefined, adminToken)).body.map((o: any) => o.id);
  assert.ok(all.includes(o1.id) && all.includes(o2.id));
  assert.equal((await call('GET', `/orders/${o2.id}`, undefined, adminToken)).status, 200);
});

test('способ оплаты обязателен', async () => {
  const token = await customer('m1@shop.test');
  const a = await product(100, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', undefined, token)).body;
  const { method, ...cardOnly } = goodCard;
  assert.equal((await call('POST', `/orders/${order.id}/pay`, cardOnly, token)).status, 400);
  assert.equal((await call('POST', `/orders/${order.id}/pay`, { method: 'cash' }, token)).status, 400);
});

test('оплата через PayPal: создание, подтверждение покупателем, capture', async () => {
  const token = await customer('pp1@shop.test');
  const a = await product(12345, 5);
  await call('PUT', `/cart/${a}`, { quantity: 2 }, token);
  const order = (await call('POST', '/orders', undefined, token)).body;

  const started = await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token);
  assert.equal(started.status, 200);
  assert.equal(started.body.status, 'new');
  assert.equal(started.body.paymentMethod, 'paypal');
  assert.ok(started.body.paypal.id);
  const stored = await pool.query('SELECT paypal_order_id FROM orders WHERE id = $1', [order.id]);
  assert.equal(stored.rows[0].paypal_order_id, started.body.paypal.id);

  // Без подтверждения покупателем capture не проходит.
  const early = await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token);
  assert.equal(early.status, 402);
  assert.equal((await call('GET', `/orders/${order.id}`, undefined, token)).body.status, 'new');

  const approve = await fetch(base + started.body.paypal.approveUrl);
  assert.equal(approve.status, 200);

  const other = await customer('pp1other@shop.test');
  assert.equal((await call('POST', `/orders/${order.id}/paypal/capture`, undefined, other)).status, 404);

  const captured = await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token);
  assert.equal(captured.status, 200);
  assert.equal(captured.body.status, 'paid');
  assert.equal(captured.body.paymentMethod, 'paypal');
  assert.ok(captured.body.paidAt);

  assert.equal((await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token)).status, 409);
  assert.equal((await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token)).status, 409);
});

test('PayPal получает сумму заказа в рублях строкой', async () => {
  const token = await customer('pp2@shop.test');
  const a = await product(10005, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', undefined, token)).body;
  const calls: string[] = [];
  const original = paypal.createOrder;
  paypal.createOrder = (amount: string) => {
    calls.push(amount);
    return original(amount);
  };
  try {
    await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token);
  } finally {
    paypal.createOrder = original;
  }
  assert.deepEqual(calls, ['100.05']);
});

test('capture без начатой оплаты PayPal невозможен, отменённый заказ не оплачивается', async () => {
  const token = await customer('pp3@shop.test');
  const a = await product(500, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', undefined, token)).body;
  assert.equal((await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token)).status, 409);

  const started = await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token);
  paypal.approve(started.body.paypal.id);
  assert.equal((await call('POST', `/orders/${order.id}/cancel`, undefined, token)).status, 200);
  assert.equal((await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token)).status, 409);
  assert.equal(await stock(a), 5);
});

async function paidOrder(email: string, price: number, qty: number, stockCount: number) {
  const token = await customer(email);
  const a = await product(price, stockCount);
  await call('PUT', `/cart/${a}`, { quantity: qty }, token);
  const order = (await call('POST', '/orders', undefined, token)).body;
  const paid = await call('POST', `/orders/${order.id}/pay`, goodCard, token);
  assert.equal(paid.status, 200);
  return { token, a, orderId: order.id as number };
}

test('отмена оплаченного картой заказа: возврат через карточный шлюз, остатки, уведомление', async () => {
  const { token, a, orderId } = await paidOrder('r1@shop.test', 700, 2, 4);
  assert.equal(await stock(a), 2);
  const refunds: [string, number][] = [];
  const original = cardGateway.refund;
  cardGateway.refund = (chargeId: string, amount: number) => {
    refunds.push([chargeId, amount]);
    return original(chargeId, amount);
  };
  let r;
  try {
    r = await call('POST', `/orders/${orderId}/cancel`, undefined, token);
  } finally {
    cardGateway.refund = original;
  }
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'cancelled');
  assert.ok(r.body.refundId.startsWith('re_'));
  const stored = await pool.query('SELECT payment_id FROM orders WHERE id = $1', [orderId]);
  assert.deepEqual(refunds, [[stored.rows[0].payment_id, 1400]]);
  assert.equal(await stock(a), 4);
  const mail = sentNotifications.filter((n) => n.to === 'r1@shop.test');
  assert.equal(mail.length, 1);
  assert.match(mail[0].text, new RegExp(`№${orderId}.*14\.00`));

  assert.equal((await call('POST', `/orders/${orderId}/cancel`, undefined, token)).status, 409);
  assert.equal(await stock(a), 4);
});

test('отмена оплаченного через PayPal заказа: возврат через PayPal', async () => {
  const token = await customer('r2@shop.test');
  const a = await product(10005, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', undefined, token)).body;
  const started = await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token);
  paypal.approve(started.body.paypal.id);
  assert.equal((await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token)).status, 200);

  const cardRefund = cardGateway.refund;
  const paypalRefund = paypal.refundCapture;
  const calls: string[] = [];
  cardGateway.refund = () => {
    calls.push('card');
    return null;
  };
  paypal.refundCapture = (captureId: string, amount: string) => {
    calls.push(`paypal:${amount}`);
    return paypalRefund(captureId, amount);
  };
  let r;
  try {
    r = await call('POST', `/orders/${order.id}/cancel`, undefined, token);
  } finally {
    cardGateway.refund = cardRefund;
    paypal.refundCapture = paypalRefund;
  }
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'cancelled');
  assert.ok(r.body.refundId.startsWith('REFUND-'));
  assert.deepEqual(calls, ['paypal:100.05']);
  assert.equal(await stock(a), 5);
  assert.equal(sentNotifications.filter((n) => n.to === 'r2@shop.test').length, 1);
});

test('если возврат не прошёл, заказ остаётся оплаченным', async () => {
  const { token, a, orderId } = await paidOrder('r3@shop.test', 500, 1, 3);
  const original = cardGateway.refund;
  cardGateway.refund = () => null;
  let r;
  try {
    r = await call('POST', `/orders/${orderId}/cancel`, undefined, token);
  } finally {
    cardGateway.refund = original;
  }
  assert.equal(r.status, 502);
  assert.equal((await call('GET', `/orders/${orderId}`, undefined, token)).body.status, 'paid');
  assert.equal(await stock(a), 2);
  assert.equal(sentNotifications.filter((n) => n.to === 'r3@shop.test').length, 0);
});

test('отмена неоплаченного заказа тоже уведомляет покупателя, без возврата', async () => {
  const token = await customer('r4@shop.test');
  const a = await product(100, 3);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', undefined, token)).body;
  const r = await call('POST', `/orders/${order.id}/cancel`, undefined, token);
  assert.equal(r.body.refundId, null);
  assert.deepEqual(sentNotifications.filter((n) => n.to === 'r4@shop.test').map((n) => n.text), [
    `Заказ №${order.id} отменён.`,
  ]);
});

test('доставка: выставляет только администратор, только для оплаченного; доставленный не отменить', async () => {
  const { token, a, orderId } = await paidOrder('d1@shop.test', 300, 1, 2);

  assert.equal((await call('POST', `/orders/${orderId}/deliver`, undefined, token)).status, 403);
  assert.equal((await call('POST', '/orders/999999/deliver', undefined, adminToken)).status, 404);

  const delivered = await call('POST', `/orders/${orderId}/deliver`, undefined, adminToken);
  assert.equal(delivered.status, 200);
  assert.equal(delivered.body.status, 'delivered');
  assert.ok(delivered.body.deliveredAt);
  assert.equal((await call('POST', `/orders/${orderId}/deliver`, undefined, adminToken)).status, 409);

  assert.equal((await call('POST', `/orders/${orderId}/cancel`, undefined, token)).status, 409);
  assert.equal((await call('POST', `/orders/${orderId}/cancel`, undefined, adminToken)).status, 409);
  assert.equal(await stock(a), 1);

  const t2 = await customer('d2@shop.test');
  await call('PUT', `/cart/${a}`, { quantity: 1 }, t2);
  const unpaid = (await call('POST', '/orders', undefined, t2)).body;
  assert.equal((await call('POST', `/orders/${unpaid.id}/deliver`, undefined, adminToken)).status, 409);
});
