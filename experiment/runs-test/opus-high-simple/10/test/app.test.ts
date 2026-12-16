import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { app, pool, initDb, paypal, cardGateway, sentNotifications, PROMO_CODES } from '../src/app';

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

const ADDR = { region: 'Москва', city: 'Москва', street: 'Тверская, 1' };
const goodCard = { method: 'card', cardNumber: '4242424242424242', expMonth: 12, expYear: 2099, cvc: '123' };
let adminToken = '';

before(async () => {
  await pool.query('DROP TABLE IF EXISTS refunds, returns, payments, order_items, orders, cart_items, products, sessions, users CASCADE');
  process.env.ADMIN_EMAIL = 'admin@shop.test';
  process.env.ADMIN_PASSWORD = 'admin123';
  process.env.ADMIN_REGION = 'Москва';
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

async function product(price: number, stockCount: number, currency?: string) {
  const r = await call('POST', '/products', { name: 'Товар', price, stock: stockCount, currency }, adminToken);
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
  assert.deepEqual(upd.body, { id, name: 'Товар', price: 12999, currency: 'RUB', stock: 7 });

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

  const order = await call('POST', '/orders', { address: ADDR }, token);
  assert.equal(order.status, 201);
  assert.equal(order.body.status, 'new');
  assert.equal(order.body.total, 2 * 1500 + 3 * 99);
  assert.equal(order.body.items.length, 2);
  assert.equal(await stock(a), 3);
  assert.equal(await stock(b), 0);

  const cart = await call('GET', '/cart', undefined, token);
  assert.equal(cart.body.items.length, 0);

  assert.equal((await call('POST', '/orders', { address: ADDR }, token)).status, 400);
});

test('заказ не оформляется, если товара не хватает', async () => {
  const token = await customer('u5@shop.test');
  const a = await product(100, 2);
  const b = await product(100, 10);
  await call('PUT', `/cart/${a}`, { quantity: 3 }, token);
  await call('PUT', `/cart/${b}`, { quantity: 1 }, token);

  const r = await call('POST', '/orders', { address: ADDR }, token);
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
  const results = await Promise.all([call('POST', '/orders', { address: ADDR }, t1), call('POST', '/orders', { address: ADDR }, t2)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await stock(a), 0);
});

test('оплата заказа картой', async () => {
  const token = await customer('u6@shop.test');
  const other = await customer('u6other@shop.test');
  const a = await product(15000, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;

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
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;
  assert.equal(await stock(a), 1);

  const cancelled = await call('POST', `/orders/${order.id}/cancel`, { reason: 'Передумал' }, token);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'cancelled');
  assert.equal(await stock(a), 4);

  // Повторная отмена не возвращает остатки ещё раз, оплатить отменённый нельзя.
  assert.equal((await call('POST', `/orders/${order.id}/cancel`, { reason: 'Передумал' }, token)).status, 409);
  assert.equal(await stock(a), 4);
  assert.equal((await call('POST', `/orders/${order.id}/pay`, goodCard, token)).status, 409);
});

test('покупатель видит только свои заказы, администратор — все', async () => {
  const t1 = await customer('v1@shop.test');
  const t2 = await customer('v2@shop.test');
  const a = await product(100, 10);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, t1);
  const o1 = (await call('POST', '/orders', { address: ADDR }, t1)).body;
  await call('PUT', `/cart/${a}`, { quantity: 1 }, t2);
  const o2 = (await call('POST', '/orders', { address: ADDR }, t2)).body;

  const list1 = (await call('GET', '/orders', undefined, t1)).body;
  assert.deepEqual(list1.map((o: any) => o.id), [o1.id]);

  assert.equal((await call('GET', `/orders/${o2.id}`, undefined, t1)).status, 404);
  assert.equal((await call('POST', `/orders/${o2.id}/cancel`, { reason: 'Передумал' }, t1)).status, 404);

  const all = (await call('GET', '/orders', undefined, adminToken)).body.map((o: any) => o.id);
  assert.ok(all.includes(o1.id) && all.includes(o2.id));
  assert.equal((await call('GET', `/orders/${o2.id}`, undefined, adminToken)).status, 200);
});

test('способ оплаты обязателен', async () => {
  const token = await customer('m1@shop.test');
  const a = await product(100, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;
  const { method, ...cardOnly } = goodCard;
  assert.equal((await call('POST', `/orders/${order.id}/pay`, cardOnly, token)).status, 400);
  assert.equal((await call('POST', `/orders/${order.id}/pay`, { method: 'cash' }, token)).status, 400);
});

test('оплата через PayPal: создание, подтверждение покупателем, capture', async () => {
  const token = await customer('pp1@shop.test');
  const a = await product(12345, 5);
  await call('PUT', `/cart/${a}`, { quantity: 2 }, token);
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;

  const started = await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token);
  assert.equal(started.status, 200);
  assert.equal(started.body.status, 'new');
  assert.deepEqual(started.body.payments.map((p: any) => [p.method, p.status]), [['paypal', 'pending']]);
  assert.ok(started.body.paypal.id);
  const stored = await pool.query('SELECT paypal_order_id FROM payments WHERE order_id = $1', [order.id]);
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
  assert.deepEqual(captured.body.payments.map((p: any) => [p.method, p.status]), [['paypal', 'succeeded']]);
  assert.ok(captured.body.paidAt);

  assert.equal((await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token)).status, 409);
  assert.equal((await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token)).status, 409);
});

test('PayPal получает сумму заказа строкой с валютой', async () => {
  const token = await customer('pp2@shop.test');
  const a = await product(10005, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;
  const calls: { currency_code: string; value: string }[] = [];
  const original = paypal.createOrder;
  paypal.createOrder = (amount) => {
    calls.push(amount);
    return original(amount);
  };
  try {
    await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token);
  } finally {
    paypal.createOrder = original;
  }
  assert.deepEqual(calls, [{ currency_code: 'RUB', value: '100.05' }]);
});

test('capture без начатой оплаты PayPal невозможен, отменённый заказ не оплачивается', async () => {
  const token = await customer('pp3@shop.test');
  const a = await product(15000, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;
  assert.equal((await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token)).status, 409);

  const started = await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token);
  paypal.approve(started.body.paypal.id);
  assert.equal((await call('POST', `/orders/${order.id}/cancel`, { reason: 'Передумал' }, token)).status, 200);
  assert.equal((await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token)).status, 409);
  assert.equal(await stock(a), 5);
});

async function paidOrder(email: string, price: number, qty: number, stockCount: number) {
  const token = await customer(email);
  const a = await product(price, stockCount);
  await call('PUT', `/cart/${a}`, { quantity: qty }, token);
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;
  const paid = await call('POST', `/orders/${order.id}/pay`, goodCard, token);
  assert.equal(paid.status, 200);
  return { token, a, orderId: order.id as number };
}

test('отмена оплаченного картой заказа: возврат через карточный шлюз, остатки, уведомление', async () => {
  const { token, a, orderId } = await paidOrder('r1@shop.test', 7000, 2, 4);
  assert.equal(await stock(a), 2);
  const refunds: [string, number, string, string][] = [];
  const original = cardGateway.refund;
  cardGateway.refund = (chargeId: string, amount: number, currency: string, reason: string) => {
    refunds.push([chargeId, amount, currency, reason]);
    return original(chargeId, amount, currency, reason);
  };
  let r;
  try {
    r = await call('POST', `/orders/${orderId}/cancel`, { reason: 'Передумал' }, token);
  } finally {
    cardGateway.refund = original;
  }
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'cancelled');
  assert.equal(r.body.payments[0].status, 'refunded');
  assert.ok(r.body.payments[0].refundIds[0].startsWith('re_'));
  assert.deepEqual(refunds, [[r.body.payments[0].providerId, 14000, 'RUB', 'Передумал']]);
  assert.equal(await stock(a), 4);
  const mail = sentNotifications.filter((n) => n.to === 'r1@shop.test');
  assert.equal(mail.length, 1);
  assert.match(mail[0].text, new RegExp(`№${orderId}.*140\\.00 RUB`));

  assert.equal((await call('POST', `/orders/${orderId}/cancel`, { reason: 'Передумал' }, token)).status, 409);
  assert.equal(await stock(a), 4);
});

test('отмена оплаченного через PayPal заказа: возврат через PayPal', async () => {
  const token = await customer('r2@shop.test');
  const a = await product(10005, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;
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
  paypal.refundCapture = (captureId, body) => {
    calls.push(`paypal:${body.amount.value} ${body.amount.currency_code} ${body.note_to_payer}`);
    return paypalRefund(captureId, body);
  };
  let r;
  try {
    r = await call('POST', `/orders/${order.id}/cancel`, { reason: 'Передумал' }, token);
  } finally {
    cardGateway.refund = cardRefund;
    paypal.refundCapture = paypalRefund;
  }
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'cancelled');
  assert.ok(r.body.payments[0].refundIds[0].startsWith('REFUND-'));
  assert.deepEqual(calls, ['paypal:100.05 RUB Передумал']);
  assert.equal(await stock(a), 5);
  assert.equal(sentNotifications.filter((n) => n.to === 'r2@shop.test').length, 1);
});

test('если возврат не прошёл, заказ остаётся оплаченным', async () => {
  const { token, a, orderId } = await paidOrder('r3@shop.test', 15000, 1, 3);
  const original = cardGateway.refund;
  cardGateway.refund = () => null;
  let r;
  try {
    r = await call('POST', `/orders/${orderId}/cancel`, { reason: 'Передумал' }, token);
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
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;
  const r = await call('POST', `/orders/${order.id}/cancel`, { reason: 'Передумал' }, token);
  assert.deepEqual(r.body.payments, []);
  assert.deepEqual(sentNotifications.filter((n) => n.to === 'r4@shop.test').map((n) => n.text), [
    `Заказ №${order.id} отменён. Причина: Передумал.`,
  ]);
});

test('доставка: выставляет только администратор, только для оплаченного; доставленный не отменить', async () => {
  const { token, a, orderId } = await paidOrder('d1@shop.test', 30000, 1, 2);

  assert.equal((await call('POST', `/orders/${orderId}/deliver`, undefined, token)).status, 403);
  assert.equal((await call('POST', '/orders/999999/deliver', undefined, adminToken)).status, 404);

  const delivered = await call('POST', `/orders/${orderId}/deliver`, undefined, adminToken);
  assert.equal(delivered.status, 200);
  assert.equal(delivered.body.status, 'delivered');
  assert.ok(delivered.body.deliveredAt);
  assert.equal((await call('POST', `/orders/${orderId}/deliver`, undefined, adminToken)).status, 409);

  assert.equal((await call('POST', `/orders/${orderId}/cancel`, { reason: 'Передумал' }, token)).status, 409);
  assert.equal((await call('POST', `/orders/${orderId}/cancel`, { reason: 'Передумал' }, adminToken)).status, 409);
  assert.equal(await stock(a), 1);

  const t2 = await customer('d2@shop.test');
  await call('PUT', `/cart/${a}`, { quantity: 1 }, t2);
  const unpaid = (await call('POST', '/orders', { address: ADDR }, t2)).body;
  assert.equal((await call('POST', `/orders/${unpaid.id}/deliver`, undefined, adminToken)).status, 409);
});

test('у цены товара есть валюта', async () => {
  const usd = await product(1999, 5, 'USD');
  const list = (await call('GET', '/products')).body;
  assert.equal(list.find((p: any) => p.id === usd).currency, 'USD');
  assert.equal((await call('POST', '/products', { name: 'X', price: 1, stock: 1, currency: 'GBP' }, adminToken)).status, 400);
  const upd = await call('PATCH', `/products/${usd}`, { currency: 'EUR' }, adminToken);
  assert.equal(upd.body.currency, 'EUR');
  assert.equal((await call('PATCH', `/products/${usd}`, { currency: 'JPY' }, adminToken)).status, 400);
});

test('в корзину нельзя положить товары в разных валютах', async () => {
  const token = await customer('cur1@shop.test');
  const usd1 = await product(1000, 5, 'USD');
  const usd2 = await product(250, 5, 'USD');
  const eur = await product(900, 5, 'EUR');
  assert.equal((await call('PUT', `/cart/${usd1}`, { quantity: 1 }, token)).status, 204);
  assert.equal((await call('PUT', `/cart/${usd2}`, { quantity: 2 }, token)).status, 204);
  const mixed = await call('PUT', `/cart/${eur}`, { quantity: 1 }, token);
  assert.equal(mixed.status, 409);
  const cart = (await call('GET', '/cart', undefined, token)).body;
  assert.equal(cart.currency, 'USD');
  assert.equal(cart.total, 1500);

  // После очистки корзины можно положить товар в другой валюте.
  await call('DELETE', `/cart/${usd1}`, undefined, token);
  await call('DELETE', `/cart/${usd2}`, undefined, token);
  assert.equal((await call('PUT', `/cart/${eur}`, { quantity: 1 }, token)).status, 204);
});

test('заказ не оформляется, если валюты в корзине разошлись', async () => {
  const token = await customer('cur2@shop.test');
  const a = await product(100, 5, 'USD');
  const b = await product(100, 5, 'USD');
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  await call('PUT', `/cart/${b}`, { quantity: 1 }, token);
  await call('PATCH', `/products/${b}`, { currency: 'EUR' }, adminToken);

  const cart = (await call('GET', '/cart', undefined, token)).body;
  assert.equal(cart.total, null);
  assert.equal(cart.currency, null);

  const r = await call('POST', '/orders', { address: ADDR }, token);
  assert.equal(r.status, 409);
  assert.equal(await stock(a), 5);
  assert.equal(await stock(b), 5);
});

test('оплата и возврат картой проходят в валюте заказа', async () => {
  const token = await customer('cur3@shop.test');
  const a = await product(4999, 5, 'EUR');
  await call('PUT', `/cart/${a}`, { quantity: 2 }, token);
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;
  assert.equal(order.currency, 'EUR');
  assert.equal(order.total, 9998);

  const calls: string[] = [];
  const charge = cardGateway.charge;
  const refund = cardGateway.refund;
  cardGateway.charge = (n: string, amount: number, currency: string) => {
    calls.push(`charge ${amount} ${currency}`);
    return charge(n, amount, currency);
  };
  cardGateway.refund = (id: string, amount: number, currency: string, reason: string) => {
    calls.push(`refund ${amount} ${currency}`);
    return refund(id, amount, currency, reason);
  };
  try {
    assert.equal((await call('POST', `/orders/${order.id}/pay`, goodCard, token)).status, 200);
    assert.equal((await call('POST', `/orders/${order.id}/cancel`, { reason: 'Передумал' }, token)).status, 200);
  } finally {
    cardGateway.charge = charge;
    cardGateway.refund = refund;
  }
  assert.deepEqual(calls, ['charge 9998 EUR', 'refund 9998 EUR']);
  const mail = sentNotifications.filter((n) => n.to === 'cur3@shop.test');
  assert.match(mail[0].text, /99\.98 EUR/);
});

test('оплата и возврат через PayPal проходят в валюте заказа', async () => {
  const token = await customer('cur4@shop.test');
  const a = await product(1050, 5, 'USD');
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;

  const calls: string[] = [];
  const create = paypal.createOrder;
  const refund = paypal.refundCapture;
  paypal.createOrder = (amount) => {
    calls.push(`create ${amount.value} ${amount.currency_code}`);
    return create(amount);
  };
  paypal.refundCapture = (id, body) => {
    calls.push(`refund ${body.amount.value} ${body.amount.currency_code}`);
    return refund(id, body);
  };
  try {
    const started = await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token);
    paypal.approve(started.body.paypal.id);
    assert.equal((await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token)).status, 200);
    const cancelled = await call('POST', `/orders/${order.id}/cancel`, { reason: 'Передумал' }, token);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.currency, 'USD');
  } finally {
    paypal.createOrder = create;
    paypal.refundCapture = refund;
  }
  assert.deepEqual(calls, ['create 10.50 USD', 'refund 10.50 USD']);
});

test('шлюзы отказывают в возврате в чужой валюте', async () => {
  const chargeId = cardGateway.charge('4242424242424242', 500, 'USD')!;
  assert.equal(cardGateway.refund(chargeId, 500, 'EUR', 'test'), null);
  assert.ok(cardGateway.refund(chargeId, 500, 'USD', 'test'));

  const pp = paypal.createOrder({ currency_code: 'EUR', value: '5.00' });
  paypal.approve(pp.id);
  const capture = paypal.captureOrder(pp.id);
  const note = 'test';
  assert.equal(paypal.refundCapture(capture.captureId!, { amount: { currency_code: 'USD', value: '5.00' }, note_to_payer: note }).status, 'FAILED');
  assert.equal(paypal.refundCapture(capture.captureId!, { amount: { currency_code: 'EUR', value: '5.00' }, note_to_payer: note }).status, 'COMPLETED');
});

async function staff(email: string, role: string, region = 'Москва') {
  const reg = await call('POST', '/auth/register', { email, password: 'secret123' });
  const set = await call('PATCH', `/users/${reg.body.id}/role`, { role }, adminToken);
  assert.equal(set.status, 200);
  assert.equal(set.body.role, role);
  const setRegion = await call('PATCH', `/users/${reg.body.id}/region`, { region }, adminToken);
  assert.equal(setRegion.status, 200);
  assert.equal(setRegion.body.region, region);
  const login = await call('POST', '/auth/login', { email, password: 'secret123' });
  return login.body.token as string;
}

test('роли назначает только администратор', async () => {
  const token = await customer('role1@shop.test');
  const reg = await call('POST', '/auth/register', { email: 'role2@shop.test', password: 'secret123' });
  assert.equal((await call('PATCH', `/users/${reg.body.id}/role`, { role: 'manager' }, token)).status, 403);
  assert.equal((await call('PATCH', `/users/${reg.body.id}/role`, { role: 'boss' }, adminToken)).status, 400);
  assert.equal((await call('PATCH', '/users/999999/role', { role: 'manager' }, adminToken)).status, 404);
});

test('менеджер видит и отменяет заказы своего региона, но не видит платежи', async () => {
  const manager = await staff('mgr@shop.test', 'manager');
  const { token, orderId } = await paidOrder('mgrc@shop.test', 30000, 1, 5);

  const all = (await call('GET', '/orders', undefined, manager)).body.map((o: any) => o.id);
  assert.ok(all.includes(orderId));
  assert.equal((await call('GET', `/orders/${orderId}`, undefined, manager)).status, 200);

  assert.equal((await call('GET', '/payments', undefined, manager)).status, 403);
  const cancelled = await call('POST', `/orders/${orderId}/cancel`, { reason: 'Нет в наличии' }, manager);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.payments[0].status, 'refunded');
  assert.equal((await call('GET', `/orders/${orderId}`, undefined, token)).body.status, 'cancelled');
  assert.equal((await call('POST', '/products', { name: 'X', price: 1, stock: 1 }, manager)).status, 403);
});

test('поддержка видит платежи, но не может сделать возврат', async () => {
  const support = await staff('sup@shop.test', 'support');
  const { token, a, orderId } = await paidOrder('supc@shop.test', 6000, 2, 5);

  const payments = await call('GET', '/payments', undefined, support);
  assert.equal(payments.status, 200);
  const p = payments.body.find((x: any) => x.orderId === orderId);
  assert.equal(p.method, 'card');
  assert.equal(p.amount, 12000);
  assert.equal(p.currency, 'RUB');
  assert.equal(p.orderStatus, 'paid');
  assert.ok(p.paymentId);
  assert.equal(p.refundedAmount, 0);

  const r = await call('POST', `/orders/${orderId}/cancel`, { reason: 'Передумал' }, support);
  assert.equal(r.status, 403);
  assert.equal((await call('GET', `/orders/${orderId}`, undefined, token)).body.status, 'paid');
  assert.equal(await stock(a), 3);

  // Чужие заказы поддержка не видит.
  assert.equal((await call('GET', `/orders/${orderId}`, undefined, support)).status, 404);
  assert.ok(!(await call('GET', '/orders', undefined, support)).body.some((o: any) => o.id === orderId));
});

test('покупатель не видит платежи', async () => {
  const token = await customer('nopay@shop.test');
  assert.equal((await call('GET', '/payments', undefined, token)).status, 403);
});

test('администратор может отменить любой заказ, включая оплаченный, с возвратом', async () => {
  const { token, a, orderId } = await paidOrder('admc@shop.test', 80000, 1, 3);
  const r = await call('POST', `/orders/${orderId}/cancel`, { reason: 'Передумал' }, adminToken);
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'cancelled');
  assert.equal(r.body.payments[0].refundIds.length, 1);
  assert.equal(await stock(a), 3);
  assert.equal(sentNotifications.filter((n) => n.to === 'admc@shop.test').length, 1);

  const t2 = await customer('admc2@shop.test');
  await call('PUT', `/cart/${a}`, { quantity: 1 }, t2);
  const unpaid = (await call('POST', '/orders', { address: ADDR }, t2)).body;
  assert.equal((await call('POST', `/orders/${unpaid.id}/cancel`, { reason: 'Передумал' }, adminToken)).status, 200);

  const payments = (await call('GET', '/payments', undefined, adminToken)).body;
  assert.equal(payments.find((x: any) => x.orderId === orderId).refundedAmount, 80000);
  assert.ok(token);
});

async function newOrder(email: string, price: number, currency: string) {
  const token = await customer(email);
  const a = await product(price, 5, currency);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const order = (await call('POST', '/orders', { address: ADDR }, token)).body;
  return { token, orderId: order.id as number };
}

test('заказ дешевле минимума (100 RUB, 2 USD, 2 EUR) оплатить нельзя', async () => {
  for (const [currency, min] of [['RUB', 10000], ['USD', 200], ['EUR', 200]] as const) {
    const low = await newOrder(`min-low-${currency}@shop.test`, min - 1, currency);
    const card = await call('POST', `/orders/${low.orderId}/pay`, goodCard, low.token);
    assert.equal(card.status, 422, currency);
    const pp = await call('POST', `/orders/${low.orderId}/pay`, { method: 'paypal' }, low.token);
    assert.equal(pp.status, 422, currency);
    assert.equal((await call('GET', `/orders/${low.orderId}`, undefined, low.token)).body.status, 'new');

    const exact = await newOrder(`min-ok-${currency}@shop.test`, min, currency);
    const paid = await call('POST', `/orders/${exact.orderId}/pay`, goodCard, exact.token);
    assert.equal(paid.status, 200, currency);
    assert.equal(paid.body.status, 'paid');
  }
});

test('недоплаченный по минимуму заказ можно отменить', async () => {
  const { token, orderId } = await newOrder('min-cancel@shop.test', 5000, 'RUB');
  assert.equal((await call('POST', `/orders/${orderId}/pay`, goodCard, token)).status, 422);
  assert.equal((await call('POST', `/orders/${orderId}/cancel`, { reason: 'Передумал' }, token)).status, 200);
});

test('отмена требует причину', async () => {
  const { token, orderId } = await newOrder('reason1@shop.test', 15000, 'RUB');
  assert.equal((await call('POST', `/orders/${orderId}/cancel`, undefined, token)).status, 400);
  assert.equal((await call('POST', `/orders/${orderId}/cancel`, { reason: '   ' }, token)).status, 400);
  assert.equal((await call('GET', `/orders/${orderId}`, undefined, token)).body.status, 'new');
});

test('причина отмены попадает в возврат, уведомление и заказ', async () => {
  const { token, orderId } = await paidOrder('reason2@shop.test', 20000, 1, 5);
  const reasons: string[] = [];
  const original = cardGateway.refund;
  cardGateway.refund = (id: string, amount: number, currency: string, reason: string) => {
    reasons.push(reason);
    return original(id, amount, currency, reason);
  };
  let r;
  try {
    r = await call('POST', `/orders/${orderId}/cancel`, { reason: 'Нашёл дешевле' }, adminToken);
  } finally {
    cardGateway.refund = original;
  }
  assert.equal(r.status, 200);
  assert.equal(r.body.cancelReason, 'Нашёл дешевле');
  assert.deepEqual(reasons, ['Нашёл дешевле']);
  const mail = sentNotifications.filter((n) => n.to === 'reason2@shop.test');
  assert.equal(mail.length, 1);
  assert.match(mail[0].text, /Причина: Нашёл дешевле\. Возврат 200\.00 RUB оформлен\./);
  assert.ok(token);
});

test('сборку начинают менеджер или администратор', async () => {
  const manager = await staff('asm-mgr@shop.test', 'manager');
  const support = await staff('asm-sup@shop.test', 'support');
  const { token, orderId } = await paidOrder('asm1@shop.test', 15000, 1, 5);

  assert.equal((await call('POST', `/orders/${orderId}/start-assembly`, undefined, token)).status, 403);
  assert.equal((await call('POST', `/orders/${orderId}/start-assembly`, undefined, support)).status, 403);
  assert.equal((await call('POST', '/orders/999999/start-assembly', undefined, manager)).status, 404);

  const started = await call('POST', `/orders/${orderId}/start-assembly`, undefined, manager);
  assert.equal(started.status, 200);
  assert.equal(started.body.assemblyStarted, true);
  assert.ok(started.body.assemblyStartedAt);
  assert.equal((await call('POST', `/orders/${orderId}/start-assembly`, undefined, adminToken)).status, 409);
  assert.equal((await call('GET', `/orders/${orderId}`, undefined, token)).body.assemblyStarted, true);
});

test('оплаченный заказ после начала сборки отменить нельзя, деньги не возвращаются', async () => {
  const { token, a, orderId } = await paidOrder('asm2@shop.test', 15000, 1, 5);
  await call('POST', `/orders/${orderId}/start-assembly`, undefined, adminToken);
  let refunds = 0;
  const original = cardGateway.refund;
  cardGateway.refund = (id: string, amount: number, currency: string, reason: string) => {
    refunds++;
    return original(id, amount, currency, reason);
  };
  try {
    assert.equal((await call('POST', `/orders/${orderId}/cancel`, { reason: 'x' }, token)).status, 409);
    assert.equal((await call('POST', `/orders/${orderId}/cancel`, { reason: 'x' }, adminToken)).status, 409);
  } finally {
    cardGateway.refund = original;
  }
  assert.equal(refunds, 0);
  assert.equal((await call('GET', `/orders/${orderId}`, undefined, token)).body.status, 'paid');
  assert.equal(await stock(a), 4);
  assert.equal(sentNotifications.filter((n) => n.to === 'asm2@shop.test').length, 0);
});

test('неоплаченный заказ после начала сборки отменить нельзя', async () => {
  const { token, orderId } = await newOrder('asm3@shop.test', 15000, 'RUB');
  const started = await call('POST', `/orders/${orderId}/start-assembly`, undefined, adminToken);
  assert.equal(started.status, 200);
  assert.equal(started.body.status, 'new');
  assert.equal((await call('POST', `/orders/${orderId}/cancel`, { reason: 'x' }, token)).status, 409);
  assert.equal((await call('GET', `/orders/${orderId}`, undefined, token)).body.status, 'new');
});

test('сборку нельзя начать у отменённого заказа', async () => {
  const { token, orderId } = await newOrder('asm4@shop.test', 15000, 'RUB');
  await call('POST', `/orders/${orderId}/cancel`, { reason: 'x' }, token);
  assert.equal((await call('POST', `/orders/${orderId}/start-assembly`, undefined, adminToken)).status, 409);
});

async function orderWith(email: string, price: number, qty: number, currency: string, promoCode?: string) {
  const token = await customer(email);
  const a = await product(price, qty + 5, currency);
  await call('PUT', `/cart/${a}`, { quantity: qty }, token);
  const r = await call('POST', '/orders', { address: ADDR, promoCode }, token);
  return { token, a, r };
}

test('скидка 10% только если сумма больше 5000 рублей', async () => {
  const exact = (await orderWith('disc1@shop.test', 250000, 2, 'RUB')).r;
  assert.equal(exact.status, 201);
  assert.equal(exact.body.subtotal, 500000);
  assert.equal(exact.body.discount, 0);
  assert.equal(exact.body.total, 500000);

  const big = (await orderWith('disc2@shop.test', 500001, 1, 'RUB')).r;
  assert.equal(big.body.subtotal, 500001);
  assert.equal(big.body.discount, 50000);
  assert.equal(big.body.total, 450001);
});

test('порог 10% для USD и EUR — 100 единиц', async () => {
  assert.equal((await orderWith('disc3@shop.test', 10000, 1, 'USD')).r.body.discount, 0);
  const usd = (await orderWith('disc4@shop.test', 10001, 1, 'USD')).r.body;
  assert.equal(usd.discount, 1000);
  assert.equal(usd.total, 9001);
  assert.equal((await orderWith('disc5@shop.test', 20000, 1, 'EUR')).r.body.discount, 2000);
});

test('промокод SALE20 даёт 20%', async () => {
  const r = (await orderWith('disc6@shop.test', 30000, 1, 'RUB', 'SALE20')).r;
  assert.equal(r.status, 201);
  assert.equal(r.body.promoCode, 'SALE20');
  assert.equal(r.body.discount, 6000);
  assert.equal(r.body.total, 24000);
  // Регистр и пробелы не важны.
  assert.equal((await orderWith('disc7@shop.test', 30000, 1, 'RUB', ' sale20 ')).r.body.discount, 6000);
});

test('неизвестный промокод отклоняется, корзина и остатки не меняются', async () => {
  const { token, a, r } = await orderWith('disc8@shop.test', 30000, 1, 'RUB', 'FREE100');
  assert.equal(r.status, 400);
  assert.equal((await call('GET', '/cart', undefined, token)).body.items.length, 1);
  assert.equal(await stock(a), 6);
});

test('скидки не складываются — применяется большая', async () => {
  const r = (await orderWith('disc9@shop.test', 600000, 1, 'RUB', 'SALE20')).r.body;
  assert.equal(r.discount, 120000);
  assert.equal(r.total, 480000);
});

test('скидка не превышает 50% суммы', async () => {
  PROMO_CODES.TEST80 = 80;
  try {
    const r = (await orderWith('disc10@shop.test', 30001, 1, 'RUB', 'TEST80')).r.body;
    assert.equal(r.discount, 15000);
    assert.equal(r.total, 15001);
  } finally {
    delete PROMO_CODES.TEST80;
  }
});

test('минимальная сумма оплаты проверяется после скидки', async () => {
  const { token, r } = await orderWith('disc11@shop.test', 12000, 1, 'RUB', 'SALE20');
  assert.equal(r.body.total, 9600);
  assert.equal((await call('POST', `/orders/${r.body.id}/pay`, goodCard, token)).status, 422);

  const ok = await orderWith('disc12@shop.test', 12500, 1, 'RUB', 'SALE20');
  assert.equal(ok.r.body.total, 10000);
  assert.equal((await call('POST', `/orders/${ok.r.body.id}/pay`, goodCard, ok.token)).status, 200);
});

test('оплата и возврат картой — на сумму после скидки', async () => {
  const { token, r } = await orderWith('disc13@shop.test', 30000, 1, 'RUB', 'SALE20');
  const calls: string[] = [];
  const charge = cardGateway.charge;
  const refund = cardGateway.refund;
  cardGateway.charge = (n: string, amount: number, currency: string) => {
    calls.push(`charge ${amount}`);
    return charge(n, amount, currency);
  };
  cardGateway.refund = (id: string, amount: number, currency: string, reason: string) => {
    calls.push(`refund ${amount}`);
    return refund(id, amount, currency, reason);
  };
  try {
    assert.equal((await call('POST', `/orders/${r.body.id}/pay`, goodCard, token)).status, 200);
    assert.equal((await call('POST', `/orders/${r.body.id}/cancel`, { reason: 'x' }, token)).status, 200);
  } finally {
    cardGateway.charge = charge;
    cardGateway.refund = refund;
  }
  assert.deepEqual(calls, ['charge 24000', 'refund 24000']);
  const mail = sentNotifications.filter((n) => n.to === 'disc13@shop.test');
  assert.match(mail[0].text, /Возврат 240\.00 RUB/);
  const payment = (await call('GET', '/payments', undefined, adminToken)).body.find((p: any) => p.orderId === r.body.id);
  assert.equal(payment.amount, 24000);
});

test('оплата и возврат через PayPal — на сумму после скидки', async () => {
  const { token, r } = await orderWith('disc14@shop.test', 600000, 1, 'RUB');
  assert.equal(r.body.total, 540000);
  const calls: string[] = [];
  const create = paypal.createOrder;
  const refund = paypal.refundCapture;
  paypal.createOrder = (amount) => {
    calls.push(`create ${amount.value}`);
    return create(amount);
  };
  paypal.refundCapture = (id, body) => {
    calls.push(`refund ${body.amount.value}`);
    return refund(id, body);
  };
  try {
    const started = await call('POST', `/orders/${r.body.id}/pay`, { method: 'paypal' }, token);
    paypal.approve(started.body.paypal.id);
    assert.equal((await call('POST', `/orders/${r.body.id}/paypal/capture`, undefined, token)).status, 200);
    assert.equal((await call('POST', `/orders/${r.body.id}/cancel`, { reason: 'x' }, token)).status, 200);
  } finally {
    paypal.createOrder = create;
    paypal.refundCapture = refund;
  }
  assert.deepEqual(calls, ['create 5400.00', 'refund 5400.00']);
});

test('заказ оплачивается частями картой; оплачен, когда сумма платежей равна сумме заказа', async () => {
  const { token, r } = await orderWith('part1@shop.test', 30000, 1, 'RUB');
  const id = r.body.id;
  const p1 = await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 10000 }, token);
  assert.equal(p1.status, 200);
  assert.equal(p1.body.status, 'new');
  assert.equal(p1.body.paidAmount, 10000);
  assert.equal(p1.body.remainingAmount, 20000);

  const p2 = await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 15000 }, token);
  assert.equal(p2.body.status, 'new');
  assert.equal(p2.body.remainingAmount, 5000);

  // Без amount оплачивается остаток.
  const p3 = await call('POST', `/orders/${id}/pay`, goodCard, token);
  assert.equal(p3.body.status, 'paid');
  assert.equal(p3.body.paidAmount, 30000);
  assert.equal(p3.body.remainingAmount, 0);
  assert.deepEqual(p3.body.payments.map((p: any) => p.amount), [10000, 15000, 5000]);
  assert.ok(p3.body.paidAt);
});

test('переплата запрещена', async () => {
  const { token, r } = await orderWith('part2@shop.test', 30000, 1, 'RUB');
  const id = r.body.id;
  assert.equal((await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 30001 }, token)).status, 422);
  assert.equal((await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 20000 }, token)).status, 200);
  assert.equal((await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 10001 }, token)).status, 422);
  assert.equal((await call('POST', `/orders/${id}/pay`, { method: 'paypal', amount: 10001 }, token)).status, 422);
  assert.equal((await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 0 }, token)).status, 400);
  assert.equal((await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 1.5 }, token)).status, 400);
  const order = (await call('GET', `/orders/${id}`, undefined, token)).body;
  assert.equal(order.paidAmount, 20000);
  assert.equal(order.status, 'new');
});

test('оплата частями разными способами: карта + PayPal', async () => {
  const { token, r } = await orderWith('part3@shop.test', 30000, 1, 'RUB');
  const id = r.body.id;
  await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 12000 }, token);
  const started = await call('POST', `/orders/${id}/pay`, { method: 'paypal' }, token);
  assert.equal(started.body.status, 'new');
  assert.equal(started.body.payments[1].amount, 18000);
  paypal.approve(started.body.paypal.id);
  const captured = await call('POST', `/orders/${id}/paypal/capture`, { paymentId: started.body.paypal.paymentId }, token);
  assert.equal(captured.status, 200);
  assert.equal(captured.body.status, 'paid');
  assert.deepEqual(captured.body.payments.map((p: any) => [p.method, p.amount, p.status]), [
    ['card', 12000, 'succeeded'],
    ['paypal', 18000, 'succeeded'],
  ]);
});

test('PayPal-платёж не проводится, если заказ уже доплатили другим способом', async () => {
  const { token, r } = await orderWith('part4@shop.test', 30000, 1, 'RUB');
  const id = r.body.id;
  const started = await call('POST', `/orders/${id}/pay`, { method: 'paypal', amount: 20000 }, token);
  paypal.approve(started.body.paypal.id);
  assert.equal((await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 15000 }, token)).status, 200);
  assert.equal((await call('POST', `/orders/${id}/paypal/capture`, undefined, token)).status, 422);
  const order = (await call('GET', `/orders/${id}`, undefined, token)).body;
  assert.equal(order.paidAmount, 15000);
  assert.equal(order.payments[0].status, 'pending');
});

test('отказ карты не создаёт платёж', async () => {
  const { token, r } = await orderWith('part5@shop.test', 30000, 1, 'RUB');
  const id = r.body.id;
  const declined = await call('POST', `/orders/${id}/pay`, { ...goodCard, cardNumber: '4000000000000002', amount: 10000 }, token);
  assert.equal(declined.status, 402);
  assert.deepEqual((await call('GET', `/orders/${id}`, undefined, token)).body.payments, []);
});

test('при отмене возвращаются все успешные платежи, каждый через своего провайдера', async () => {
  const { token, a, r } = await orderWith('part6@shop.test', 30000, 1, 'RUB');
  const id = r.body.id;
  await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 10000 }, token);
  const pp = await call('POST', `/orders/${id}/pay`, { method: 'paypal', amount: 5000 }, token);
  paypal.approve(pp.body.paypal.id);
  await call('POST', `/orders/${id}/paypal/capture`, undefined, token);
  // Ещё один PayPal-платёж ждёт подтверждения — денег по нему нет.
  await call('POST', `/orders/${id}/pay`, { method: 'paypal', amount: 5000 }, token);

  const calls: string[] = [];
  const cardRefund = cardGateway.refund;
  const paypalRefund = paypal.refundCapture;
  cardGateway.refund = (cid: string, amount: number, currency: string, reason: string) => {
    calls.push(`card ${amount} ${reason}`);
    return cardRefund(cid, amount, currency, reason);
  };
  paypal.refundCapture = (cid, body) => {
    calls.push(`paypal ${body.amount.value} ${body.note_to_payer}`);
    return paypalRefund(cid, body);
  };
  let res;
  try {
    res = await call('POST', `/orders/${id}/cancel`, { reason: 'Долго' }, token);
  } finally {
    cardGateway.refund = cardRefund;
    paypal.refundCapture = paypalRefund;
  }
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'cancelled');
  assert.deepEqual(calls, ['card 10000 Долго', 'paypal 50.00 Долго']);
  assert.deepEqual(res.body.payments.map((p: any) => p.status), ['refunded', 'refunded', 'cancelled']);
  assert.equal(res.body.paidAmount, 0);
  assert.equal(await stock(a), 6);
  const mail = sentNotifications.filter((n) => n.to === 'part6@shop.test');
  assert.match(mail[0].text, /Возврат 150\.00 RUB оформлен/);
});

test('если один из возвратов не прошёл, заказ не отменяется, а сделанные возвраты не повторяются', async () => {
  const { token, a, r } = await orderWith('part7@shop.test', 30000, 1, 'RUB');
  const id = r.body.id;
  await call('POST', `/orders/${id}/pay`, { ...goodCard, amount: 10000 }, token);
  const pp = await call('POST', `/orders/${id}/pay`, { method: 'paypal', amount: 5000 }, token);
  paypal.approve(pp.body.paypal.id);
  await call('POST', `/orders/${id}/paypal/capture`, undefined, token);

  const paypalRefund = paypal.refundCapture;
  paypal.refundCapture = () => ({ status: 'FAILED' });
  let res;
  try {
    res = await call('POST', `/orders/${id}/cancel`, { reason: 'x' }, token);
  } finally {
    paypal.refundCapture = paypalRefund;
  }
  assert.equal(res.status, 502);
  let order = (await call('GET', `/orders/${id}`, undefined, token)).body;
  assert.equal(order.status, 'new');
  assert.deepEqual(order.payments.map((p: any) => p.status), ['refunded', 'succeeded']);
  assert.equal(await stock(a), 5);

  let cardRefunds = 0;
  const cardRefund = cardGateway.refund;
  cardGateway.refund = (cid: string, amount: number, currency: string, reason: string) => {
    cardRefunds++;
    return cardRefund(cid, amount, currency, reason);
  };
  try {
    res = await call('POST', `/orders/${id}/cancel`, { reason: 'x' }, token);
  } finally {
    cardGateway.refund = cardRefund;
  }
  assert.equal(res.status, 200);
  assert.equal(cardRefunds, 0);
  order = res.body;
  assert.equal(order.status, 'cancelled');
  assert.deepEqual(order.payments.map((p: any) => p.status), ['refunded', 'refunded']);
  assert.equal(await stock(a), 6);
});

test('поддержка видит все платежи заказа', async () => {
  const support = await staff('part-sup@shop.test', 'support');
  const { token, r } = await orderWith('part8@shop.test', 30000, 1, 'RUB');
  await call('POST', `/orders/${r.body.id}/pay`, { ...goodCard, amount: 10000 }, token);
  await call('POST', `/orders/${r.body.id}/pay`, { ...goodCard, amount: 20000 }, token);
  const list = (await call('GET', '/payments', undefined, support)).body.filter((p: any) => p.orderId === r.body.id);
  assert.deepEqual(list.map((p: any) => [p.method, p.amount, p.status, p.orderStatus]), [
    ['card', 10000, 'succeeded', 'paid'],
    ['card', 20000, 'succeeded', 'paid'],
  ]);
});

const SPB = { region: 'Санкт-Петербург', city: 'Санкт-Петербург', street: 'Невский, 1' };

async function orderIn(email: string, address: object, price = 30000) {
  const token = await customer(email);
  const a = await product(price, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  const r = await call('POST', '/orders', { address }, token);
  assert.equal(r.status, 201);
  return { token, a, orderId: r.body.id as number };
}

test('адрес доставки обязателен, регион заказа берётся из адреса', async () => {
  const token = await customer('reg1@shop.test');
  const a = await product(30000, 5);
  await call('PUT', `/cart/${a}`, { quantity: 1 }, token);
  assert.equal((await call('POST', '/orders', undefined, token)).status, 400);
  assert.equal((await call('POST', '/orders', { address: { city: 'X', street: 'Y' } }, token)).status, 400);
  assert.equal((await call('POST', '/orders', { address: { ...SPB, street: ' ' } }, token)).status, 400);
  assert.equal((await call('GET', '/cart', undefined, token)).body.items.length, 1);

  const r = await call('POST', '/orders', { address: { ...SPB, region: ' Санкт-Петербург ' } }, token);
  assert.equal(r.status, 201);
  assert.equal(r.body.deliveryRegion, 'Санкт-Петербург');
  assert.deepEqual(r.body.deliveryAddress, SPB);
});

test('у пользователя есть регион: при регистрации и назначает администратор', async () => {
  const reg = await call('POST', '/auth/register', { email: 'reg2@shop.test', password: 'secret123', region: 'Казань' });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.region, 'Казань');
  const token = await customer('reg3@shop.test');
  assert.equal((await call('PATCH', `/users/${reg.body.id}/region`, { region: 'Сочи' }, token)).status, 403);
  assert.equal((await call('PATCH', `/users/${reg.body.id}/region`, { region: '' }, adminToken)).status, 400);
  assert.equal((await call('PATCH', '/users/999999/region', { region: 'Сочи' }, adminToken)).status, 404);
  const upd = await call('PATCH', `/users/${reg.body.id}/region`, { region: 'Сочи' }, adminToken);
  assert.equal(upd.body.region, 'Сочи');
});

test('менеджер видит и отменяет только заказы своего региона', async () => {
  const mskManager = await staff('reg-mgr-msk@shop.test', 'manager', 'Москва');
  const spbManager = await staff('reg-mgr-spb@shop.test', 'manager', 'Санкт-Петербург');
  const msk = await orderIn('reg4@shop.test', ADDR);
  const spb = await orderIn('reg5@shop.test', SPB);

  const mskList = (await call('GET', '/orders', undefined, mskManager)).body.map((o: any) => o.id);
  assert.ok(mskList.includes(msk.orderId));
  assert.ok(!mskList.includes(spb.orderId));
  const spbList = (await call('GET', '/orders', undefined, spbManager)).body.map((o: any) => o.id);
  assert.ok(spbList.includes(spb.orderId) && !spbList.includes(msk.orderId));

  assert.equal((await call('GET', `/orders/${spb.orderId}`, undefined, mskManager)).status, 404);
  assert.equal((await call('POST', `/orders/${spb.orderId}/cancel`, { reason: 'x' }, mskManager)).status, 404);
  assert.equal((await call('GET', `/orders/${spb.orderId}`, undefined, spb.token)).body.status, 'new');

  const ok = await call('POST', `/orders/${spb.orderId}/cancel`, { reason: 'x' }, spbManager);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.status, 'cancelled');
});

test('администратор видит и отменяет только заказы своего региона', async () => {
  const spb = await orderIn('reg6@shop.test', SPB);
  const msk = await orderIn('reg7@shop.test', ADDR);
  const list = (await call('GET', '/orders', undefined, adminToken)).body.map((o: any) => o.id);
  assert.ok(list.includes(msk.orderId));
  assert.ok(!list.includes(spb.orderId));
  assert.equal((await call('GET', `/orders/${spb.orderId}`, undefined, adminToken)).status, 404);
  assert.equal((await call('POST', `/orders/${spb.orderId}/cancel`, { reason: 'x' }, adminToken)).status, 404);
  assert.equal((await call('POST', `/orders/${spb.orderId}/start-assembly`, undefined, adminToken)).status, 404);
  assert.equal((await call('POST', `/orders/${msk.orderId}/cancel`, { reason: 'x' }, adminToken)).status, 200);

  const spbAdmin = await staff('reg-adm-spb@shop.test', 'admin', 'Санкт-Петербург');
  assert.equal((await call('POST', `/orders/${spb.orderId}/cancel`, { reason: 'x' }, spbAdmin)).status, 200);
});

test('сотрудник без региона не видит чужих заказов', async () => {
  const reg = await call('POST', '/auth/register', { email: 'reg-noreg@shop.test', password: 'secret123' });
  await call('PATCH', `/users/${reg.body.id}/role`, { role: 'manager' }, adminToken);
  const token = (await call('POST', '/auth/login', { email: 'reg-noreg@shop.test', password: 'secret123' })).body.token;
  const msk = await orderIn('reg8@shop.test', ADDR);
  assert.deepEqual((await call('GET', '/orders', undefined, token)).body, []);
  assert.equal((await call('GET', `/orders/${msk.orderId}`, undefined, token)).status, 404);
});

test('поддержка видит платежи только по заказам своего региона', async () => {
  const mskSupport = await staff('reg-sup-msk@shop.test', 'support', 'Москва');
  const spbSupport = await staff('reg-sup-spb@shop.test', 'support', 'Санкт-Петербург');
  const msk = await orderIn('reg9@shop.test', ADDR);
  const spb = await orderIn('reg10@shop.test', SPB);
  await call('POST', `/orders/${msk.orderId}/pay`, goodCard, msk.token);
  await call('POST', `/orders/${spb.orderId}/pay`, goodCard, spb.token);

  const mskPayments = (await call('GET', '/payments', undefined, mskSupport)).body.map((p: any) => p.orderId);
  assert.ok(mskPayments.includes(msk.orderId));
  assert.ok(!mskPayments.includes(spb.orderId));
  const spbPayments = (await call('GET', '/payments', undefined, spbSupport)).body.map((p: any) => p.orderId);
  assert.ok(spbPayments.includes(spb.orderId) && !spbPayments.includes(msk.orderId));

  // Администратор тоже видит платежи только своего региона.
  const adminPayments = (await call('GET', '/payments', undefined, adminToken)).body.map((p: any) => p.orderId);
  assert.ok(adminPayments.includes(msk.orderId) && !adminPayments.includes(spb.orderId));

  // Возврат поддержке по-прежнему недоступен.
  assert.equal((await call('POST', `/orders/${spb.orderId}/cancel`, { reason: 'x' }, spbSupport)).status, 403);
});

test('покупатель видит только свои заказы независимо от региона', async () => {
  const a = await orderIn('reg11@shop.test', SPB);
  const b = await orderIn('reg12@shop.test', SPB);
  const list = (await call('GET', '/orders', undefined, a.token)).body.map((o: any) => o.id);
  assert.deepEqual(list, [a.orderId]);
  assert.equal((await call('GET', `/orders/${b.orderId}`, undefined, a.token)).status, 404);
  assert.equal((await call('POST', `/orders/${b.orderId}/cancel`, { reason: 'x' }, a.token)).status, 404);
});

// Заказ из нескольких позиций, оплаченный одним платежом картой.
async function multiOrder(email: string, lines: [number, number][], promoCode?: string, pay = true) {
  const token = await customer(email);
  const ids: number[] = [];
  for (const [price, qty] of lines) {
    const id = await product(price, qty + 10);
    ids.push(id);
    await call('PUT', `/cart/${id}`, { quantity: qty }, token);
  }
  const order = (await call('POST', '/orders', { address: ADDR, promoCode }, token)).body;
  if (pay) assert.equal((await call('POST', `/orders/${order.id}/pay`, goodCard, token)).status, 200);
  return { token, ids, order };
}

test('возврат части позиций без отмены: сумма с учётом скидки, позиции на склад', async () => {
  const manager = await staff('ret-mgr1@shop.test', 'manager');
  // 2 × 100 + 1 × 50 = 250 RUB, промокод −20% → 200 RUB.
  const { token, ids, order } = await multiOrder('ret1@shop.test', [[10000, 2], [5000, 1]], 'SALE20');
  assert.equal(order.total, 20000);
  const before = await stock(ids[0]);

  const r = await call('POST', `/orders/${order.id}/returns`, { items: [{ productId: ids[0], quantity: 1 }], reason: 'Брак' }, manager);
  assert.equal(r.status, 201);
  const o = r.body.order;
  assert.equal(o.status, 'paid');
  assert.equal(o.refundedAmount, 8000);
  assert.equal(o.payments[0].refundedAmount, 8000);
  assert.equal(o.payments[0].status, 'succeeded');
  assert.equal(o.items.find((i: any) => i.productId === ids[0]).returnedQuantity, 1);
  assert.deepEqual(o.returns.map((x: any) => [x.amount, x.refunded, x.status, x.reason]), [[8000, 8000, 'completed', 'Брак']]);
  assert.equal(await stock(ids[0]), before + 1);
  const mail = sentNotifications.filter((n) => n.to === 'ret1@shop.test');
  assert.match(mail[0].text, /возврат 80\.00 RUB\. Причина: Брак/);
  assert.equal((await call('GET', `/orders/${order.id}`, undefined, token)).body.status, 'paid');
});

test('несколько возвратов по заказу: в сумме ровно оплаченное, не больше', async () => {
  // 3 × 100.01 = 300.03, скидка 20% (60.01) → 240.02.
  const { ids, order } = await multiOrder('ret2@shop.test', [[10001, 3]], 'SALE20');
  assert.equal(order.total, 24002);
  const one = { items: [{ productId: ids[0], quantity: 1 }], reason: 'x' };
  const r1 = await call('POST', `/orders/${order.id}/returns`, one, adminToken);
  const r2 = await call('POST', `/orders/${order.id}/returns`, one, adminToken);
  const r3 = await call('POST', `/orders/${order.id}/returns`, one, adminToken);
  assert.deepEqual(r3.body.order.returns.map((x: any) => x.amount), [8000, 8000, 8002]);
  assert.equal(r3.body.order.refundedAmount, 24002);
  assert.equal(r3.body.order.payments[0].status, 'refunded');
  assert.ok(r1.status === 201 && r2.status === 201 && r3.status === 201);

  // Больше возвращать нечего.
  assert.equal((await call('POST', `/orders/${order.id}/returns`, one, adminToken)).status, 409);
});

test('нельзя вернуть больше, чем куплено, чужой товар или без причины', async () => {
  const { ids, order } = await multiOrder('ret3@shop.test', [[15000, 2]]);
  const other = await product(100, 1);
  const ret = (items: any, reason: any = 'x') => call('POST', `/orders/${order.id}/returns`, { items, reason }, adminToken);
  assert.equal((await ret([{ productId: ids[0], quantity: 3 }])).status, 409);
  assert.equal((await ret([{ productId: other, quantity: 1 }])).status, 400);
  assert.equal((await ret([{ productId: ids[0], quantity: 1 }, { productId: ids[0], quantity: 1 }])).status, 400);
  assert.equal((await ret([])).status, 400);
  assert.equal((await ret([{ productId: ids[0], quantity: 0 }])).status, 400);
  assert.equal((await ret([{ productId: ids[0], quantity: 1 }], '')).status, 400);
  assert.equal((await ret([{ productId: ids[0], quantity: 2 }])).status, 201);
  assert.equal((await ret([{ productId: ids[0], quantity: 1 }])).status, 409);
});

test('возврат распределяется по нескольким платежам через их провайдеров', async () => {
  const { token, ids, order } = await multiOrder('ret4@shop.test', [[15000, 2]], undefined, false);
  await call('POST', `/orders/${order.id}/pay`, { ...goodCard, amount: 10000 }, token);
  const pp = await call('POST', `/orders/${order.id}/pay`, { method: 'paypal' }, token);
  paypal.approve(pp.body.paypal.id);
  assert.equal((await call('POST', `/orders/${order.id}/paypal/capture`, undefined, token)).body.status, 'paid');

  const calls: string[] = [];
  const cardRefund = cardGateway.refund;
  const paypalRefund = paypal.refundCapture;
  cardGateway.refund = (id: string, amount: number, currency: string, reason: string) => {
    calls.push(`card ${amount}`);
    return cardRefund(id, amount, currency, reason);
  };
  paypal.refundCapture = (id, body) => {
    calls.push(`paypal ${body.amount.value}`);
    return paypalRefund(id, body);
  };
  let r;
  try {
    r = await call('POST', `/orders/${order.id}/returns`, { items: [{ productId: ids[0], quantity: 1 }], reason: 'x' }, adminToken);
  } finally {
    cardGateway.refund = cardRefund;
    paypal.refundCapture = paypalRefund;
  }
  assert.equal(r.status, 201);
  assert.deepEqual(calls, ['card 10000', 'paypal 50.00']);
  assert.deepEqual(r.body.order.payments.map((p: any) => [p.method, p.refundedAmount, p.status]), [
    ['card', 10000, 'refunded'],
    ['paypal', 5000, 'succeeded'],
  ]);
});

test('возврат делают только менеджер или администратор своего региона', async () => {
  const support = await staff('ret-sup@shop.test', 'support');
  const spbManager = await staff('ret-mgr-spb@shop.test', 'manager', 'Санкт-Петербург');
  const { token, ids, order } = await multiOrder('ret5@shop.test', [[15000, 2]]);
  const body = { items: [{ productId: ids[0], quantity: 1 }], reason: 'x' };
  assert.equal((await call('POST', `/orders/${order.id}/returns`, body, token)).status, 403);
  assert.equal((await call('POST', `/orders/${order.id}/returns`, body, support)).status, 403);
  assert.equal((await call('POST', `/orders/${order.id}/returns`, body, spbManager)).status, 404);
  assert.equal((await call('GET', `/orders/${order.id}`, undefined, token)).body.refundedAmount, 0);
});

test('возврат только для оплаченного или доставленного заказа', async () => {
  const unpaid = await multiOrder('ret6@shop.test', [[15000, 1]], undefined, false);
  const body = (id: number) => ({ items: [{ productId: id, quantity: 1 }], reason: 'x' });
  assert.equal((await call('POST', `/orders/${unpaid.order.id}/returns`, body(unpaid.ids[0]), adminToken)).status, 409);

  const delivered = await multiOrder('ret7@shop.test', [[15000, 2]]);
  await call('POST', `/orders/${delivered.order.id}/deliver`, undefined, adminToken);
  const r = await call('POST', `/orders/${delivered.order.id}/returns`, body(delivered.ids[0]), adminToken);
  assert.equal(r.status, 201);
  assert.equal(r.body.order.status, 'delivered');
  assert.equal(r.body.order.refundedAmount, 15000);
});

test('отмена после частичного возврата возвращает только остаток денег и позиций', async () => {
  const { token, ids, order } = await multiOrder('ret8@shop.test', [[15000, 2]]);
  const stockAfterOrder = await stock(ids[0]);
  await call('POST', `/orders/${order.id}/returns`, { items: [{ productId: ids[0], quantity: 1 }], reason: 'x' }, adminToken);
  assert.equal(await stock(ids[0]), stockAfterOrder + 1);

  const refunds: number[] = [];
  const original = cardGateway.refund;
  cardGateway.refund = (id: string, amount: number, currency: string, reason: string) => {
    refunds.push(amount);
    return original(id, amount, currency, reason);
  };
  let r;
  try {
    r = await call('POST', `/orders/${order.id}/cancel`, { reason: 'Передумал' }, token);
  } finally {
    cardGateway.refund = original;
  }
  assert.equal(r.status, 200);
  assert.deepEqual(refunds, [15000]);
  assert.equal(r.body.refundedAmount, 30000);
  assert.equal(await stock(ids[0]), stockAfterOrder + 2);
  const mail = sentNotifications.filter((n) => n.to === 'ret8@shop.test');
  assert.match(mail[mail.length - 1].text, /Возврат 150\.00 RUB оформлен/);
});

test('если провайдер отказал в возврате позиций, позиции не возвращаются на склад', async () => {
  const { ids, order } = await multiOrder('ret9@shop.test', [[15000, 2]]);
  const before = await stock(ids[0]);
  const original = cardGateway.refund;
  cardGateway.refund = () => null;
  let r;
  try {
    r = await call('POST', `/orders/${order.id}/returns`, { items: [{ productId: ids[0], quantity: 1 }], reason: 'x' }, adminToken);
  } finally {
    cardGateway.refund = original;
  }
  assert.equal(r.status, 502);
  const o = (await call('GET', `/orders/${order.id}`, undefined, adminToken)).body;
  assert.deepEqual(o.returns.map((x: any) => [x.status, x.refunded]), [['failed', 0]]);
  assert.equal(o.items[0].returnedQuantity, 0);
  assert.equal(o.refundedAmount, 0);
  assert.equal(await stock(ids[0]), before);
});

test('шлюзы принимают частичные возвраты, но не больше списанного', async () => {
  const chargeId = cardGateway.charge('4242424242424242', 1000, 'RUB')!;
  assert.ok(cardGateway.refund(chargeId, 600, 'RUB', 'a'));
  assert.equal(cardGateway.refund(chargeId, 401, 'RUB', 'b'), null);
  assert.ok(cardGateway.refund(chargeId, 400, 'RUB', 'c'));

  const pp = paypal.createOrder({ currency_code: 'USD', value: '10.00' });
  paypal.approve(pp.id);
  const capture = paypal.captureOrder(pp.id).captureId!;
  const refund = (value: string) => paypal.refundCapture(capture, { amount: { currency_code: 'USD', value }, note_to_payer: 'x' }).status;
  assert.equal(refund('7.50'), 'COMPLETED');
  assert.equal(refund('2.51'), 'FAILED');
  assert.equal(refund('2.50'), 'COMPLETED');
});
