import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Server } from 'node:http';
import { createApp } from '../src/app';
import { connect, initialize } from '../src/db';
import { cardGateway, paypalGateway } from '../src/payments';
import { decimalAmount } from '../src/money';

const schema = 'test_' + randomBytes(10).toString('hex');
const db = connect('-c search_path=' + schema);
const port = Number(process.env.PORT);
let server: Server;
let admin: string, manager: string, support: string, alice: string, bob: string;
const password = 'pass-12345';
const card = { cardToken: 'tok_success' };
const cancellation = { reason: 'Ошибся при выборе товара' };
const region = 'Москва';
const localDelivery = { deliveryAddress: { region, addressLine: 'ул. Тверская, 1' } };
const remoteDelivery = { deliveryAddress: { region: 'Татарстан', addressLine: 'Казань, ул. Баумана, 1' } };
const sale = { ...localDelivery, promoCode: 'SALE20' };
const paypal = { method: 'paypal', approvalId: 'pp_approved' };

async function request(method: string, path: string, token?: string, body?: unknown, expected?: number) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify(body)
  });
  const data = response.status === 204 ? null : await response.json() as any;
  if (expected !== undefined) assert.equal(response.status, expected, method + ' ' + path + ' ' + JSON.stringify(data));
  return { code: response.status, data };
}
const get = async (path: string, token?: string) => (await request('GET', path, token, undefined, 200)).data;
const post = async (path: string, token?: string, body?: unknown, code = 201) =>
  (await request('POST', path, token, body, code)).data;
const put = async (token: string, id: number, quantity: number, code = 200) =>
  (await request('PUT', '/cart/items/' + id, token, { quantity }, code)).data;
const product = async (stock: number) => (await post('/products', admin, { name: 'Чай', stock, priceKopecks: 10055 })).id;
const stock = async (id: number) => (await get('/products')).find((p: any) => p.id === id).stock;

async function account(email: string, userRegion = region) {
  const user = await post('/auth/register', undefined, { email, password, region: userRegion });
  assert.equal(user.region, userRegion);
  assert.equal(user.role, 'customer');
  assert.equal(user.password_hash, undefined);
  const login = await post('/auth/login', undefined, { email, password }, 200);
  assert.equal(login.user.region, userRegion);
  return login.token;
}

before(async () => {
  assert.ok(port > 0);
  await db.query('CREATE SCHEMA ' + schema);
  await initialize(db);
  server = createApp(db).listen(port, '127.0.0.1');
  await once(server, 'listening');
  async function staff(role: string) {
    const email = role + '@example.com';
    const token = await account(email);
    await db.query('UPDATE users SET role=$1 WHERE email=$2', [role, email]);
    return token;
  }
  admin = await staff('admin');
  manager = await staff('manager');
  support = await staff('support');
  alice = await account('alice@example.com');
  bob = await account('bob@example.com');
});
beforeEach(async () => {
  await db.query('TRUNCATE refunds, item_returns, payments, cancellation_notifications, order_items, orders, cart_items, products');
});
after(async () => {
  if (server?.listening) {
    server.close();
    await once(server, 'close');
  }
  try {
    await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  } finally {
    await db.end();
  }
});

test('Регистрация, вход, проверка прав и целочисленных цен', async () => {
  await post('/auth/register', undefined, { email: 'a@example.com', password, region, role: 'admin' }, 400);
  await post('/auth/register', undefined, { email: 'Alice@example.com', password, region }, 409);
  await post('/auth/login', undefined, { email: 'alice@example.com', password: 'incorrect' }, 401);
  await request('GET', '/orders', undefined, undefined, 401);
  await request('GET', '/cart', 'invalid', undefined, 401);
  await post('/products', alice, { name: 'Кофе', stock: 1, priceKopecks: 500 }, 403);
  await post('/products', admin, { name: 'Кофе', stock: 1, priceKopecks: 5.5 }, 400);
});

test('Изменение корзины, оформление, доступ к заказам и оплата', async () => {
  const id = await product(5);
  const other = await product(3);
  await post('/orders', alice, localDelivery, 409);
  await put(alice, id, 0, 400);
  await put(alice, id, 6, 409);
  await put(alice, id, 1);
  assert.equal((await put(alice, id, 2)).totalKopecks, 20110);
  await put(alice, other, 1);
  await request('DELETE', '/cart/items/' + other, alice, undefined, 204);
  assert.equal((await get('/cart', alice)).items.length, 1);
  assert.deepEqual((await get('/cart', bob)).items, []);
  assert.equal(await stock(id), 5);
  await put(alice, other, 1);
  const order = await post('/orders', alice, localDelivery);
  assert.equal(order.status, 'pending');
  assert.equal(order.totalKopecks, 30165);
  assert.equal(order.items.length, 2);
  assert.equal(await stock(id), 3);
  assert.equal(await stock(other), 2);
  assert.deepEqual((await get('/cart', alice)).items, []);
  const path = '/orders/' + order.id;
  await request('PATCH', '/products/' + id, admin, { priceKopecks: 999 }, 200);
  assert.deepEqual(await get(path, alice), order);
  assert.deepEqual(await get('/orders', alice), [order]);
  assert.deepEqual(await get('/orders', bob), []);
  assert.deepEqual(await get('/orders', admin), [order]);
  await request('GET', path, bob, undefined, 404);
  await post(path + '/pay', bob, card, 404);
  await post(path + '/cancel', bob, cancellation, 404);
  await post(path + '/pay', alice, { cardToken: 'tok_declined' }, 402);
  assert.equal((await get(path, admin)).status, 'pending');
  const paid = await post(path + '/pay', alice, card, 200);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paymentMethod, 'card');
  await post(path + '/pay', alice, card, 409);
  assert.equal(await stock(id), 3);
  const cancelled = await post(path + '/cancel', alice, cancellation, 200);
  assert.equal(cancelled.refund.amountKopecks, 30165);
  assert.equal(cancelled.refund.provider, 'card');
  assert.equal(await stock(id), 5);
  assert.equal(await stock(other), 3);
});

test('Последняя единица достаётся одному покупателю, отмена возвращает её только один раз', async () => {
  const id = await product(1);
  await put(alice, id, 1);
  await put(bob, id, 1);
  const tokens = [alice, bob];
  const results = await Promise.all(tokens.map(t => request('POST', '/orders', t, localDelivery)));
  assert.deepEqual(results.map(r => r.code).sort(), [201, 409]);
  const winner = results.findIndex(r => r.code === 201);
  const loser = tokens[1 - winner];
  const path = '/orders/' + results[winner].data.id;
  assert.equal(await stock(id), 0);
  assert.equal((await get('/cart', loser)).items[0].quantity, 1);
  const cancellations = await Promise.all([1, 2].map(() => request('POST', path + '/cancel', tokens[winner], cancellation)));
  assert.deepEqual(cancellations.map(r => r.code).sort(), [200, 409]);
  assert.equal(await stock(id), 1);
  assert.equal((await get(path, admin)).status, 'cancelled');
  assert.equal((await get(path, admin)).refund, null);
  assert.equal((await get('/notifications', tokens[winner])).length, 1);
  await post(path + '/pay', tokens[winner], card, 409);
  await request('DELETE', '/cart/items/' + id, loser, undefined, 204);
});

test('Нехватка одного товара сохраняет корзину и остатки остальных товаров', async () => {
  const first = await product(4);
  const second = await product(2);
  await put(bob, first, 3);
  await put(bob, second, 2);
  await request('PATCH', '/products/' + second, admin, { stock: 1 }, 200);
  const before = await get('/orders', admin);
  await post('/orders', bob, localDelivery, 409);
  assert.deepEqual(await get('/orders', admin), before);
  assert.equal(await stock(first), 4);
  assert.equal((await get('/cart', bob)).items.length, 2);
  await put(bob, second, 1);
  const order = await post('/orders', bob, localDelivery);
  assert.equal((await get('/orders', admin)).length, before.length + 1);
  await post('/orders/' + order.id + '/cancel', bob, cancellation, 200);
  assert.equal(await stock(first), 4);
  assert.equal(await stock(second), 1);
});

test('Двойное оформление и одновременные оплата и отмена', async () => {
  const id = await product(2);
  await put(alice, id, 1);
  const results = await Promise.all([1, 2].map(() => request('POST', '/orders', alice, localDelivery)));
  assert.deepEqual(results.map(r => r.code).sort(), [201, 409]);
  const path = '/orders/' + results.find(r => r.code === 201)!.data.id;
  const [pay, cancel] = await Promise.all([
    request('POST', path + '/pay', alice, card), request('POST', path + '/cancel', alice, cancellation)
  ]);
  assert.equal(cancel.code, 200);
  assert.ok([200, 409].includes(pay.code));
  const result = await get(path, alice);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.refund?.provider ?? null, pay.code === 200 ? 'card' : null);
  assert.equal(await stock(id), 2);
});

test('Точное представление суммы даже для больших заказов', () => {
  assert.equal(decimalAmount(1), '0.01');
  assert.equal(decimalAmount(100), '1.00');
  assert.equal(decimalAmount(1055), '10.55');
  assert.equal(decimalAmount(Number.MAX_SAFE_INTEGER), '90071992547409.91');
});

test('Скидка 10% действует строго выше 5000 рублей и округляется по всему заказу', async () => {
  const item = await post('/products', admin, { name: 'Чай', priceKopecks: 250000, stock: 6 });
  const extra = await post('/products', admin, { name: 'Пакет', priceKopecks: 1, stock: 6 });
  for (const [quantity, discount] of [[0, 0], [1, 50000], [5, 50001]]) {
    await put(alice, item.id, 2);
    if (quantity) await put(alice, extra.id, quantity);
    const order = await post('/orders', alice, localDelivery);
    assert.equal(order.subtotalKopecks, 500000 + quantity);
    assert.equal(order.promoCode, null);
    assert.equal(order.discountKopecks, discount);
    assert.equal(order.totalKopecks, 500000 + quantity - discount);
  }
});

test('SALE20 заменяет скидку 10%, оплата и возврат используют зафиксированный итог', async t => {
  const charge = t.mock.method(cardGateway, 'charge');
  const refund = t.mock.method(cardGateway, 'refund');
  const item = await post('/products', admin, { name: 'Чай', priceKopecks: 300000, stock: 2 });
  await put(alice, item.id, 2);
  await post('/orders', alice, { ...localDelivery, promoCode: 'SALE90' }, 400);
  await post('/orders', alice, { ...sale, discountKopecks: 590000 }, 400);
  const order = await post('/orders', alice, sale);
  assert.equal(order.promoCode, 'SALE20');
  assert.equal(order.subtotalKopecks, 600000);
  assert.equal(order.discountKopecks, 120000);
  assert.equal(order.totalKopecks, 480000);
  const path = '/orders/' + order.id;
  await request('PATCH', '/products/' + item.id, admin, { priceKopecks: 1 }, 200);
  assert.deepEqual(await get(path, manager), order);
  await post(path + '/pay', alice, card, 200);
  assert.deepEqual(charge.mock.calls[0].arguments[1], { minor: 480000, currency: 'RUB' });
  assert.equal((await get('/payments', support))[0].amountKopecks, 480000);
  const cancelled = await post(path + '/cancel', admin, cancellation, 200);
  assert.equal(cancelled.refund.amountKopecks, 480000);
  assert.deepEqual(refund.mock.calls[0].arguments[1], { minor: 480000, currency: 'RUB' });
  assert.ok((await get('/notifications', alice))[0].message.includes('4800.00 ₽'));
  await assert.rejects(db.query('UPDATE orders SET discount_kopecks=total_kopecks+1 WHERE id=$1', [order.id]),
    { code: '23514' });
});

for (const [currency, minimum] of Object.entries({ RUB: 10000, USD: 200, EUR: 200 })) {
  test(`В ${currency} минимум оплаты проверяется после SALE20, PayPal возвращает итог`, async t => {
    const capture = t.mock.method(paypalGateway, 'capture');
    const refund = t.mock.method(paypalGateway, 'refundInvoice');
    const priceKopecks = minimum * 5 / 4;
    const item = await post('/products', admin, { name: 'Чай', priceKopecks: priceKopecks - 1, currency, stock: 2 });
    await put(alice, item.id, 1);
    const low = await post('/orders', alice, sale);
    assert.equal(low.totalKopecks, minimum - 1);
    await post('/orders/' + low.id + '/pay', alice, paypal, 409);
    assert.equal(capture.mock.callCount(), 0);
    await request('PATCH', '/products/' + item.id, admin, { priceKopecks }, 200);
    await put(alice, item.id, 1);
    const order = await post('/orders', alice, sale);
    assert.equal(order.totalKopecks, minimum);
    const path = '/orders/' + order.id;
    await post(path + '/pay', alice, paypal, 200);
    await post(path + '/cancel', alice, cancellation, 200);
    const amount = { currency, value: currency === 'RUB' ? '100.00' : '2.00' };
    assert.deepEqual(capture.mock.calls[0].arguments[0].amount, amount);
    assert.deepEqual(refund.mock.calls[0].arguments[0].amount, amount);
  });
}

test('Корзина с разными валютами не суммируется и не списывается', async () => {
  const data = { name: 'Кофе', priceKopecks: 123, stock: 5 };
  await post('/products', admin, { ...data, currency: 'GBP' }, 400);
  const first = await product(3);
  const second = (await post('/products', admin, { ...data, currency: 'EUR' })).id;
  await request('PATCH', '/products/' + second, admin, { currency: null }, 400);
  assert.equal((await put(alice, first, 1)).currency, 'RUB');
  const mixed = await put(alice, second, 2);
  assert.equal(mixed.currency, null);
  assert.equal(mixed.totalKopecks, null);
  assert.deepEqual(mixed.items.map((item: any) => item.currency), ['RUB', 'EUR']);
  await post('/orders', alice, localDelivery, 409);
  assert.deepEqual(await get('/orders', admin), []);
  assert.deepEqual(await get('/cart', alice), mixed);
  assert.equal(await stock(first), 3);
  assert.equal(await stock(second), 5);
  await request('PATCH', '/products/' + first, admin, { currency: 'EUR' }, 200);
  const order = await post('/orders', alice, localDelivery);
  assert.equal(order.currency, 'EUR');
  assert.equal(order.totalKopecks, 10301);
  assert.deepEqual(order.items.map((item: any) => item.currency), ['EUR', 'EUR']);
});

for (const [currency, minimum] of Object.entries({ RUB: 10000, USD: 200, EUR: 200 })) {
  test(`Минимум оплаты в ${currency} проверяется до вызова обоих шлюзов`, async t => {
    const charge = t.mock.method(cardGateway, 'charge');
    const capture = t.mock.method(paypalGateway, 'capture');
    const item = await post('/products', admin, {
      name: 'Чай', currency, priceKopecks: minimum - 1, stock: 4
    });
    await put(alice, item.id, 1);
    const order = await post('/orders', alice, localDelivery);
    const path = '/orders/' + order.id;
    // A later price change must not make this order eligible for payment.
    await request('PATCH', '/products/' + item.id, admin, { priceKopecks: minimum + 1 }, 200);
    for (const body of [card, paypal]) {
      const response = await post(path + '/pay', alice, body, 409);
      assert.ok(response.error.includes(currency === 'RUB' ? '100.00 ₽' : '2.00 ' + currency));
    }
    assert.equal(charge.mock.callCount(), 0);
    assert.equal(capture.mock.callCount(), 0);
    assert.deepEqual(await get(path, alice), order);
    assert.deepEqual(await get('/payments', support), []);
    assert.equal(await stock(item.id), 3);
    const cancelled = await post(path + '/cancel', alice, cancellation, 200);
    assert.equal(cancelled.refund, null);
    assert.equal(await stock(item.id), 4);

    await request('PATCH', '/products/' + item.id, admin, { priceKopecks: minimum / 2 }, 200);
    for (const body of [card, paypal]) {
      await put(alice, item.id, 2);
      const exact = await post('/orders', alice, localDelivery);
      assert.equal(exact.totalKopecks, minimum);
      const paid = await post('/orders/' + exact.id + '/pay', alice, body, 200);
      assert.equal(paid.status, 'paid');
    }
    assert.equal(charge.mock.callCount(), 1);
    assert.equal(capture.mock.callCount(), 1);
  });
}

for (const currency of ['RUB', 'USD', 'EUR']) {
  for (const method of ['card', 'paypal']) {
    test(`${method} получает исходную сумму в ${currency} при оплате и возврате`, async t => {
      const charge = t.mock.method(cardGateway, 'charge');
      const refund = t.mock.method(cardGateway, 'refund');
      const capture = t.mock.method(paypalGateway, 'capture');
      const refundInvoice = t.mock.method(paypalGateway, 'refundInvoice');
      const item = await post('/products', admin, { name: 'Чай', priceKopecks: 5123, currency, stock: 3 });
      assert.equal(item.currency, currency);
      await request('PATCH', '/products/' + item.id, admin, { name: 'Чай чёрный' }, 200);
      const cart = await put(alice, item.id, 2);
      assert.equal(cart.currency, currency);
      assert.equal(cart.totalKopecks, 10246);
      const order = await post('/orders', alice, localDelivery);
      const path = '/orders/' + order.id;
      const other = currency === 'USD' ? 'EUR' : 'USD';
      await request('PATCH', '/products/' + item.id, admin, { priceKopecks: 777, currency: other }, 200);
      const body = method === 'card' ? card : paypal;
      await post(path + '/pay', alice, { ...body, currency: other }, 400);
      const paid = await post(path + '/pay', alice, body, 200);
      assert.equal(paid.currency, currency);
      assert.equal(paid.items[0].currency, currency);
      const result = await post(path + '/cancel', alice, cancellation, 200);
      assert.equal(result.refund.reason, cancellation.reason);
      assert.equal(result.refund.currency, currency);
      assert.equal(result.refund.amountKopecks, 10246);
      assert.deepEqual(await get(path, admin), result);
      const message = (await get('/notifications', alice))[0].message;
      assert.ok(message.includes('102.46 ' + (currency === 'RUB' ? '₽' : currency)));
      if (method === 'card') {
        const amount = { minor: 10246, currency };
        assert.deepEqual(charge.mock.calls[0].arguments[1], amount);
        assert.deepEqual(refund.mock.calls[0].arguments[1], amount);
        assert.equal(refund.mock.calls[0].arguments[2], cancellation.reason);
      } else {
        const amount = { value: '102.46', currency };
        assert.deepEqual(capture.mock.calls[0].arguments[0].amount, amount);
        assert.deepEqual(refundInvoice.mock.calls[0].arguments[0].amount, amount);
        assert.equal(refundInvoice.mock.calls[0].arguments[0].reason, cancellation.reason);
      }
    });
  }
}

test('PayPal доступен владельцу, способ сохраняется только после успешной оплаты', async () => {
  const id = await product(3);
  await put(alice, id, 2);
  const order = await post('/orders', alice, localDelivery);
  const path = '/orders/' + order.id;
  const pay = path + '/pay';
  assert.equal(order.paymentMethod, null);
  await post(pay, bob, paypal, 404);
  await post(pay, admin, paypal, 404);
  await post(pay, alice, { method: 'paypal', ...card }, 400);
  await post(pay, alice, { method: 'unknown', ...card }, 400);
  await post(pay, alice, { ...paypal, totalKopecks: 1 }, 400);
  await post(pay, alice, { ...paypal, approvalId: 'pp_declined' }, 402);
  assert.deepEqual(await get(path, alice), order);
  const paid = await post(pay, alice, paypal, 200);
  assert.equal(paid.payments.length, 1);
  assert.deepEqual(paid, { ...order, status: 'paid', paymentMethod: 'paypal',
    payments: paid.payments, paidKopecks: order.totalKopecks, remainingKopecks: 0 });
  assert.deepEqual(await get('/orders', admin), [paid]);
  await post(pay, alice, paypal, 409);
  await post(pay, alice, card, 409);
  await post(path + '/deliver', admin, undefined, 200);
  await post(path + '/cancel', alice, cancellation, 409);
  assert.equal(await stock(id), 1);
});

for (const [method, body] of [['card', card], ['paypal', paypal]] as const) {
  test(`Отмена через ${method} возвращает деньги и товар один раз и уведомляет владельца`, async () => {
    const id = await product(4);
    await put(alice, id, 2);
    const order = await post('/orders', alice, localDelivery);
    const path = '/orders/' + order.id;
    await post(path + '/pay', alice, body, 200);
    await post(path + '/cancel', bob, cancellation, 404);
    const results = await Promise.all([alice, admin].map(token => request('POST', path + '/cancel', token, cancellation)));
    assert.deepEqual(results.map(r => r.code).sort(), [200, 409]);
    const cancelled = await get(path, admin);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.paymentMethod, method);
    assert.equal(cancelled.refund.provider, method);
    assert.equal(cancelled.refund.reference, method + '-refund-' + cancelled.payments[0].paymentId);
    assert.equal(cancelled.refund.amountKopecks, 20110);
    assert.equal(await stock(id), 4);
    await post(path + '/deliver', admin, undefined, 409);
    await post(path + '/pay', alice, body, 409);
    const messages = await get('/notifications', alice);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].orderId, order.id);
    assert.equal(messages[0].reason, cancellation.reason);
    assert.ok(messages[0].message.includes(cancellation.reason));
    assert.match(messages[0].message, /201\.10 ₽/);
    assert.deepEqual(await get('/notifications', bob), []);
    assert.deepEqual(await get('/notifications', admin), []);
  });
}

test('Доставку отмечает администратор только после оплаты, отмена затем недоступна', async () => {
  const id = await product(1);
  await put(bob, id, 1);
  const path = '/orders/' + (await post('/orders', bob, localDelivery)).id;
  await post(path + '/deliver', admin, undefined, 409);
  await post(path + '/pay', bob, card, 200);
  await post(path + '/deliver', bob, undefined, 403);
  const delivered = await post(path + '/deliver', admin, undefined, 200);
  assert.equal(delivered.status, 'delivered');
  assert.equal(delivered.paymentMethod, 'card');
  assert.equal(delivered.refund, null);
  await post(path + '/start-assembly', admin, undefined, 409);
  await post(path + '/cancel', bob, cancellation, 409);
  await post(path + '/cancel', admin, cancellation, 409);
  await post(path + '/deliver', admin, undefined, 409);
  await post(path + '/pay', bob, card, 409);
  assert.deepEqual(await get(path, bob), delivered);
  assert.deepEqual(await get('/notifications', bob), []);
  assert.equal(await stock(id), 0);
});

test('Одновременные доставка и отмена не могут обе пройти', async () => {
  const id = await product(1);
  await put(alice, id, 1);
  const path = '/orders/' + (await post('/orders', alice, localDelivery)).id;
  await post(path + '/pay', alice, paypal, 200);
  const [cancel, deliver] = await Promise.all([
    request('POST', path + '/cancel', alice, cancellation), request('POST', path + '/deliver', admin)
  ]);
  assert.deepEqual([cancel.code, deliver.code].sort(), [200, 409]);
  const final = await get(path, alice);
  const cancelled = cancel.code === 200;
  assert.equal(final.status, cancelled ? 'cancelled' : 'delivered');
  assert.equal(Boolean(final.refund), cancelled);
  assert.equal(await stock(id), cancelled ? 1 : 0);
  assert.equal((await get('/notifications', alice)).length, cancelled ? 1 : 0);
});

test('После отказа PayPal можно выбрать карту или отменить заказ', async () => {
  const id = await product(2);
  for (const cancel of [false, true]) {
    await put(bob, id, 1);
    const path = '/orders/' + (await post('/orders', bob, localDelivery)).id;
    await post(path + '/pay', bob, { ...paypal, approvalId: 'pp_declined' }, 402);
    if (cancel) {
      await post(path + '/cancel', bob, cancellation, 200);
      await post(path + '/pay', bob, paypal, 409);
    } else {
      const paid = await post(path + '/pay', bob, { method: 'card', ...card }, 200);
      assert.equal(paid.paymentMethod, 'card');
    }
  }
  assert.equal(await stock(id), 1);
});

test('Части разными способами, отказ и возврат каждого платежа после скидки', async t => {
  const cardRefund = t.mock.method(cardGateway, 'refund');
  const paypalRefund = t.mock.method(paypalGateway, 'refundInvoice');
  const item = await post('/products', admin, { name: 'Чай', currency: 'EUR', priceKopecks: 1250, stock: 1 });
  await put(alice, item.id, 1);
  const order = await post('/orders', alice, sale);
  const path = '/orders/' + order.id;
  const pay = path + '/pay';
  assert.equal(order.remainingKopecks, 1000);
  for (const amountKopecks of [0, -1, 0.5, '1', null]) {
    await post(pay, alice, { ...card, amountKopecks }, 400);
  }
  const partial = await post(pay, alice, { ...card, amountKopecks: 1 }, 200);
  assert.equal(partial.status, 'pending');
  assert.equal(partial.paidKopecks, 1);
  assert.equal(partial.remainingKopecks, 999);
  await post(path + '/deliver', admin, undefined, 409);
  await post(pay, alice, { ...paypal, amountKopecks: 1000 }, 409);
  await post(pay, alice, { method: 'paypal', approvalId: 'pp_declined', amountKopecks: 300 }, 402);
  assert.deepEqual(await get(path, alice), partial);
  const next = await post(pay, alice, { ...paypal, amountKopecks: 300 }, 200);
  assert.equal(next.remainingKopecks, 699);
  const paid = await post(pay, alice, card, 200);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paidKopecks, 1000);
  assert.equal(paid.remainingKopecks, 0);
  assert.deepEqual(paid.payments.map((p: any) => p.amountKopecks), [1, 300, 699]);
  await post(pay, alice, { ...card, amountKopecks: 1 }, 409);
  const cancelled = await post(path + '/cancel', admin, cancellation, 200);
  await post(path + '/cancel', alice, cancellation, 409);
  assert.equal(cancelled.paidKopecks, 0);
  assert.equal(cancelled.remainingKopecks, 0);
  assert.equal(cancelled.refunds.length, 3);
  for (const [index, p] of paid.payments.entries()) {
    const r = cancelled.refunds[index];
    assert.equal(r.paymentId, p.paymentId);
    assert.equal(r.amountKopecks, p.amountKopecks);
    assert.equal(r.provider, p.paymentMethod);
    assert.equal(r.currency, 'EUR');
    assert.equal(r.reason, cancellation.reason);
  }
  assert.equal(cardRefund.mock.callCount(), 2);
  assert.equal(paypalRefund.mock.callCount(), 1);
  assert.equal(paypalRefund.mock.calls[0].arguments[0].invoiceId, String(paid.payments[1].paymentId));
  assert.equal(await stock(item.id), 1);
  const history = await get('/payments', support);
  assert.equal(history.length, 3);
  assert.ok(history.every((p: any) => p.status === 'refunded'));
  const notices = await get('/notifications', alice);
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /10\.00 EUR/);
});

test('Отмена частично оплаченного заказа возвращает только внесённые средства', async () => {
  const id = await product(1);
  await put(support, id, 1);
  const path = '/orders/' + (await post('/orders', support, localDelivery)).id;
  for (const body of [card, paypal]) {
    await post(path + '/pay', support, { ...body, amountKopecks: 123 }, 200);
  }
  await post(path + '/cancel', support, cancellation, 403);
  const cancelled = await post(path + '/cancel', admin, cancellation, 200);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.refunds.map((r: any) => r.amountKopecks), [123, 123]);
  assert.equal(await stock(id), 1);
  assert.match((await get('/notifications', support))[0].message, /2\.46 ₽/);
});

test('Параллельные взносы не вызывают переплату даже при неполном остатке', async t => {
  const charge = t.mock.method(cardGateway, 'charge');
  await put(alice, await product(1), 1);
  const path = '/orders/' + (await post('/orders', alice, localDelivery)).id;
  const attempts = await Promise.all([1, 2].map(() =>
    request('POST', path + '/pay', alice, { ...card, amountKopecks: 6000 })));
  assert.deepEqual(attempts.map(r => r.code).sort(), [200, 409]);
  assert.equal(charge.mock.callCount(), 1);
  const result = await post(path + '/pay', alice, { ...paypal, amountKopecks: 4055 }, 200);
  assert.equal(result.status, 'paid');
  assert.equal(result.paidKopecks, 10055);
  assert.equal(result.payments.length, 2);
});

const selection = (productId: number, quantity = 1) => ({ items: [{ productId, quantity }] });

test('Два возврата со скидкой распределяются между шлюзами, отмена возвращает остаток', async t => {
  const cardRefund = t.mock.method(cardGateway, 'refund');
  const paypalRefund = t.mock.method(paypalGateway, 'refundInvoice');
  const id = await product(3);
  await put(alice, id, 3);
  const path = '/orders/' + (await post('/orders', alice, sale)).id;
  await post(path + '/pay', alice, { ...card, amountKopecks: 6033 }, 200);
  await post(path + '/pay', alice, paypal, 200);
  await request('PATCH', '/products/' + id, admin, { priceKopecks: 1, currency: 'USD' }, 200);
  const reason = 'Повреждена упаковка';
  const first = await post(path + '/refunds', manager, { ...selection(id), reason }, 200);
  assert.equal(first.status, 'paid');
  assert.equal(first.totalKopecks, 24132);
  assert.equal(first.refundedKopecks, 8044);
  assert.equal(first.paidKopecks, 16088);
  assert.equal(first.remainingKopecks, 0);
  assert.equal(first.items[0].returnedQuantity, 1);
  assert.equal(first.returns[0].amountKopecks, 8044);
  assert.deepEqual(first.refunds.map((r: any) => r.amountKopecks), [2011, 6033]);
  assert.ok(first.refunds.every((r: any) => r.returnId === first.returns[0].id && r.reason === reason));
  assert.deepEqual(cardRefund.mock.calls[0].arguments[1], { minor: 2011, currency: 'RUB' });
  assert.deepEqual(paypalRefund.mock.calls[0].arguments[0].amount, { value: '60.33', currency: 'RUB' });
  const history = await get('/payments', support);
  assert.equal(history.length, 2);
  assert.ok(history.every((p: any) => p.status === 'partially_refunded'));
  await post(path + '/pay', alice, card, 409);
  const second = await post(path + '/refunds', admin, selection(id), 200);
  assert.equal(second.returns.length, 2);
  assert.equal(second.paidKopecks, 8044);
  assert.equal(await stock(id), 2);
  await post(path + '/refunds', manager, selection(id, 2), 409);
  const cancelled = await post(path + '/cancel', alice, cancellation, 200);
  assert.equal(cancelled.refundedKopecks, 24132);
  assert.equal(cancelled.paidKopecks, 0);
  assert.equal(cancelled.refunds.length, 6);
  assert.equal(cancelled.refunds[0].reason, reason);
  assert.equal(cancelled.refunds[5].reason, cancellation.reason);
  assert.equal(await stock(id), 3);
  await post(path + '/refunds', admin, selection(id), 409);
  assert.match((await get('/notifications', alice))[0].message, /80\.44 ₽/);
});

test('Скидка 10% распределяется до копейки при возврате нескольких позиций после доставки', async () => {
  const ids = [];
  for (const stock of [2, 1]) {
    const item = await post('/products', admin, { name: 'Набор', stock, priceKopecks: 200005 });
    ids.push(item.id);
    await put(alice, item.id, stock);
  }
  const order = await post('/orders', alice, localDelivery);
  assert.equal(order.discountKopecks, 60002);
  const path = '/orders/' + order.id;
  await post(path + '/pay', alice, card, 200);
  await post(path + '/deliver', admin, undefined, 200);
  const batch = { items: ids.map(productId => ({ productId, quantity: 1 })) };
  const first = await post(path + '/refunds', admin, batch, 200);
  assert.equal(first.refundedKopecks, 360008);
  const last = await post(path + '/refunds', manager, selection(ids[0]), 200);
  assert.equal(last.status, 'delivered');
  assert.equal(last.refundedKopecks, order.totalKopecks);
  assert.equal(last.remainingKopecks, 0);
  assert.equal(last.paidKopecks, 0);
  assert.equal(last.payments[0].status, 'refunded');
  assert.equal(await stock(ids[0]), 2);
  assert.equal(await stock(ids[1]), 1);
  await post(path + '/refunds', manager, selection(ids[0]), 409);
});

test('Возврат ограничен оплатой, остатком товара и полномочиями сотрудника', async () => {
  const id = await product(2);
  const other = await product(1);
  await put(alice, id, 2);
  const path = '/orders/' + (await post('/orders', alice, localDelivery)).id;
  const url = path + '/refunds';
  await post(url, admin, selection(id), 409);
  const partial = await post(path + '/pay', alice, { ...card, amountKopecks: 10055 }, 200);
  for (const token of [support, alice, bob]) await post(url, token, selection(id), 403);
  for (const body of [{ items: [] }, selection(id, 0), selection(other),
    { ...selection(id), amountKopecks: 1 }, { items: [...selection(id).items, ...selection(id).items] }]) {
    await post(url, manager, body, 400);
  }
  await post(url, admin, selection(id, 2), 409);
  assert.deepEqual(await get(path, alice), partial);
  const result = await post(url, manager, selection(id), 200);
  assert.equal(result.status, 'pending');
  assert.equal(result.remainingKopecks, 10055);
  await post(url, admin, selection(id), 409);
  assert.equal(await stock(id), 1);
  const paid = await post(path + '/pay', alice, paypal, 200);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paidKopecks, 10055);
});

test('Отказ второй заглушки откатывает записи возврата и склад', async t => {
  const id = await product(2);
  await put(alice, id, 2);
  const path = '/orders/' + (await post('/orders', alice, localDelivery)).id;
  await post(path + '/pay', alice, { ...card, amountKopecks: 10055 }, 200);
  const paid = await post(path + '/pay', alice, paypal, 200);
  t.mock.method(paypalGateway, 'refundInvoice', async () => ({ id: 'failed', status: 'FAILED' }));
  await post(path + '/refunds', admin, selection(id), 502);
  assert.deepEqual(await get(path, alice), paid);
  assert.equal(await stock(id), 0);
});

test('Конкурирующие возвраты последней единицы не дублируют деньги и остатки', async t => {
  const gateway = t.mock.method(cardGateway, 'refund');
  const id = await product(1);
  await put(alice, id, 1);
  const path = '/orders/' + (await post('/orders', alice, localDelivery)).id;
  await post(path + '/pay', alice, card, 200);
  const responses = await Promise.all([admin, manager].map(token =>
    request('POST', path + '/refunds', token, selection(id))));
  assert.deepEqual(responses.map(r => r.code).sort(), [200, 409]);
  assert.equal(gateway.mock.callCount(), 1);
  assert.equal(await stock(id), 1);
  assert.equal((await get(path, alice)).returns.length, 1);
});

test('При одновременной оплате картой и через PayPal проходит один платёж', async () => {
  await put(alice, await product(1), 1);
  const path = '/orders/' + (await post('/orders', alice, localDelivery)).id;
  const responses = await Promise.all([card, paypal].map(body => request('POST', path + '/pay', alice, body)));
  assert.deepEqual(responses.map(r => r.code).sort(), [200, 409]);
  const order = await get(path, alice);
  assert.equal(order.status, 'paid');
  assert.equal(order.paymentMethod, responses[0].code === 200 ? 'card' : 'paypal');
});

test('Менеджер видит и отменяет заказы своего региона, покупатели видят только свои', async () => {
  const id = await product(2);
  await put(alice, id, 1);
  const first = await post('/orders', alice, localDelivery);
  await put(bob, id, 1);
  const second = await post('/orders', bob, localDelivery);
  const path = '/orders/' + first.id;
  assert.deepEqual(await get('/orders', alice), [first]);
  assert.deepEqual(await get('/orders', bob), [second]);
  assert.deepEqual(await get('/orders', manager), [second, first]);
  assert.deepEqual(await get(path, manager), first);
  assert.deepEqual(await get('/orders', support), []);
  await request('GET', path, support, undefined, 404);
  await post(path + '/cancel', support, cancellation, 404);
  for (const token of [manager, support]) {
    await post(path + '/pay', token, card, 404);
    await post(path + '/deliver', token, undefined, 403);
    await request('PATCH', '/products/' + id, token, { stock: 5 }, 403);
  }
  const cancelled = await post(path + '/cancel', manager, cancellation, 200);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.refund, null);
  assert.equal(await stock(id), 1);
  assert.deepEqual(await get('/payments', support), []);
});

test('Регион регистрации и адрес доставки обязательны, нельзя подменить регион заказа', async () => {
  for (const invalid of [undefined, ' ', 12]) {
    await post('/auth/register', undefined, { email: 'bad@example.com', password, region: invalid }, 400);
  }
  const id = await product(1);
  await put(alice, id, 1);
  for (const body of [undefined, {}, { deliveryAddress: { region } },
    { deliveryAddress: { region: ' ', addressLine: 'Дом 2' } },
    { ...remoteDelivery, deliveryRegion: region }]) {
    await post('/orders', alice, body, 400);
  }
  assert.equal(await stock(id), 1);
  assert.equal((await get('/cart', alice)).items.length, 1);
});

test('Регион доставки определяет доступ к заказам, платежам и возвратам независимо от региона покупателя', async () => {
  const otherRegion = remoteDelivery.deliveryAddress.region;
  const remoteManager = await account('regional-manager@example.com', otherRegion);
  const remoteAdmin = await account('regional-admin@example.com', otherRegion);
  const remoteSupport = await account('regional-support@example.com', otherRegion);
  for (const role of ['manager', 'admin', 'support']) {
    await db.query('UPDATE users SET role=$1 WHERE email=$2', [role, 'regional-' + role + '@example.com']);
  }
  const id = await product(2);
  await put(alice, id, 1);
  const local = await post('/orders', alice, localDelivery);
  const localPaid = await post('/orders/' + local.id + '/pay', alice, card, 200);
  await put(alice, id, 1);
  const remote = await post('/orders', alice, remoteDelivery);
  assert.equal(remote.deliveryRegion, otherRegion);
  assert.deepEqual(remote.deliveryAddress, remoteDelivery.deliveryAddress);
  const path = '/orders/' + remote.id;
  await post(path + '/pay', alice, { ...card, amountKopecks: 200 }, 200);
  const paid = await post(path + '/pay', alice, paypal, 200);
  assert.deepEqual(await get('/orders', alice), [paid, localPaid]);
  assert.deepEqual(await get('/orders', bob), []);
  for (const token of [manager, admin]) {
    assert.deepEqual(await get('/orders', token), [localPaid]);
    await post(path + '/refunds', token, selection(id), 404);
    await request('GET', path, token, undefined, 404);
    await post(path + '/cancel', token, cancellation, 404);
  }
  await post(path + '/start-assembly', admin, undefined, 404);
  await post(path + '/deliver', admin, undefined, 404);
  for (const token of [remoteManager, remoteAdmin]) {
    assert.deepEqual(await get('/orders', token), [paid]);
    assert.deepEqual(await get(path, token), paid);
    await post('/orders/' + local.id + '/cancel', token, cancellation, 404);
  }
  for (const token of [support, admin]) {
    const payments = await get('/payments?region=Татарстан', token);
    assert.deepEqual(payments.map((p: any) => p.orderId), [local.id]);
  }
  assert.equal(await stock(id), 0);
  assert.deepEqual(await get('/notifications', alice), []);
  const cancelled = await post(path + '/cancel', remoteManager, cancellation, 200);
  assert.equal(cancelled.refunds.length, 2);
  assert.equal(await stock(id), 1);
  assert.equal((await get('/notifications', alice))[0].orderId, remote.id);
  const history = await get('/payments', remoteSupport);
  assert.equal(history.length, 2);
  assert.ok(history.every((p: any) => p.orderId === remote.id && p.status === 'refunded'));
  await db.query('UPDATE users SET region=$1 WHERE email=$2', [region, 'regional-manager@example.com']);
  assert.deepEqual(await get('/orders', remoteManager), [localPaid]);
  await request('GET', path, remoteManager, undefined, 404);
  await db.query("UPDATE users SET region=NULL WHERE email='regional-manager@example.com'");
  assert.deepEqual(await get('/orders', remoteManager), []);
  await post('/orders/' + local.id + '/cancel', remoteManager, cancellation, 404);
});

test('Поддержка видит платежи, администратор возвращает деньги владельцу заказа', async () => {
  const item = await post('/products', admin, { name: 'Чай', currency: 'USD', priceKopecks: 299, stock: 3 });
  await put(alice, item.id, 2);
  const order = await post('/orders', alice, localDelivery);
  const path = '/orders/' + order.id;
  const firstPaid = await post(path + '/pay', alice, paypal, 200);
  await put(bob, item.id, 1);
  const other = await post('/orders', bob, localDelivery);
  const secondPaid = await post('/orders/' + other.id + '/pay', bob, card, 200);
  await post('/orders/' + other.id + '/deliver', admin, undefined, 200);
  const payments = [
    { paymentId: secondPaid.payments[0].paymentId, orderId: other.id, paymentMethod: 'card', amountKopecks: 299, currency: 'USD', status: 'paid' },
    { paymentId: firstPaid.payments[0].paymentId, orderId: order.id, paymentMethod: 'paypal', amountKopecks: 598, currency: 'USD', status: 'paid' }
  ];
  await request('GET', '/payments', undefined, undefined, 401);
  for (const token of [manager, alice, bob]) await request('GET', '/payments', token, undefined, 403);
  assert.deepEqual(await get('/payments', support), payments);
  assert.deepEqual(await get('/payments', admin), payments);
  await post(path + '/cancel', support, cancellation, 404);
  assert.equal(await stock(item.id), 0);
  const reason = 'Товар повреждён';
  const cancelled = await post(path + '/cancel', admin, { reason }, 200);
  assert.equal(cancelled.refund.provider, 'paypal');
  assert.equal(cancelled.refund.reason, reason);
  assert.equal((await get('/notifications', alice))[0].reason, reason);
  assert.equal(cancelled.refund.amountKopecks, 598);
  assert.equal(cancelled.refund.currency, 'USD');
  assert.equal(await stock(item.id), 2);
  assert.equal((await get('/notifications', alice))[0].orderId, order.id);
  assert.deepEqual(await get('/notifications', admin), []);
  payments[1].status = 'refunded';
  assert.deepEqual(await get('/payments', support), payments);
});

test('Поддержка не может инициировать возврат даже как владелец заказа', async t => {
  const refund = t.mock.method(cardGateway, 'refund');
  const id = await product(1);
  await put(support, id, 1);
  const path = '/orders/' + (await post('/orders', support, localDelivery)).id;
  const paid = await post(path + '/pay', support, card, 200);
  await post(path + '/cancel', support, cancellation, 403);
  assert.equal(refund.mock.callCount(), 0);
  assert.deepEqual(await get(path, support), paid);
  assert.equal(await stock(id), 0);
  assert.deepEqual(await get('/notifications', support), []);
});

test('Причина обязательна и сохраняется при отмене неоплаченного заказа', async () => {
  const id = await product(1);
  await put(alice, id, 1);
  const order = await post('/orders', alice, localDelivery);
  const path = '/orders/' + order.id;
  for (const body of [undefined, {}, { reason: null }, { reason: '   ' }, { reason: 42 }]) {
    await post(path + '/cancel', alice, body, 400);
  }
  assert.deepEqual(await get(path, alice), order);
  assert.equal(await stock(id), 0);
  assert.deepEqual(await get('/notifications', alice), []);
  const reason = 'Изменился адрес доставки';
  const cancelled = await post(path + '/cancel', alice, { reason: '  ' + reason + '  ' }, 200);
  assert.equal(cancelled.cancellationReason, reason);
  assert.equal(cancelled.refund, null);
  const [notice] = await get('/notifications', alice);
  assert.equal(notice.reason, reason);
  assert.ok(notice.message.includes(reason));
  await post(path + '/start-assembly', admin, undefined, 409);
});

for (const status of ['pending', 'paid']) {
  test(`Сборка блокирует отмену заказа ${status} у владельца и администратора`, async t => {
    const refund = t.mock.method(cardGateway, 'refund');
    const id = await product(1);
    await put(alice, id, 1);
    const order = await post('/orders', alice, localDelivery);
    const path = '/orders/' + order.id;
    assert.equal(order.assemblyStarted, false);
    if (status === 'paid') await post(path + '/pay', alice, card, 200);
    for (const token of [alice, support, manager]) await post(path + '/start-assembly', token, undefined, 403);
    const assembling = await post(path + '/start-assembly', admin, undefined, 200);
    assert.equal(assembling.assemblyStarted, true);
    assert.equal(assembling.status, status);
    await post(path + '/start-assembly', admin, undefined, 409);
    for (const token of [alice, admin]) await post(path + '/cancel', token, cancellation, 409);
    assert.deepEqual(await get(path, alice), assembling);
    if (status === 'pending') {
      const paid = await post(path + '/pay', alice, card, 200);
      assert.equal(paid.assemblyStarted, true);
      await post(path + '/cancel', alice, cancellation, 409);
    }
    assert.equal(refund.mock.callCount(), 0);
    assert.equal(await stock(id), 0);
    assert.deepEqual(await get('/notifications', alice), []);
    await post(path + '/deliver', admin, undefined, 200);
  });
}

test('При одновременной сборке и отмене проходит только один запрос', async () => {
  const id = await product(1);
  await put(alice, id, 1);
  const path = '/orders/' + (await post('/orders', alice, localDelivery)).id;
  await post(path + '/pay', alice, paypal, 200);
  await post(path + '/cancel', admin, {}, 400);
  const [start, cancel] = await Promise.all([
    request('POST', path + '/start-assembly', admin),
    request('POST', path + '/cancel', alice, cancellation)
  ]);
  assert.deepEqual([start.code, cancel.code].sort(), [200, 409]);
  const final = await get(path, alice);
  const started = start.code === 200;
  assert.equal(final.assemblyStarted, started);
  assert.equal(final.status, started ? 'paid' : 'cancelled');
  assert.equal(final.refund?.reason ?? null, started ? null : cancellation.reason);
  assert.equal(await stock(id), started ? 0 : 1);
  assert.equal((await get('/notifications', alice)).length, started ? 0 : 1);
});
