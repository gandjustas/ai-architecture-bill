import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { test } from 'node:test';
import { Pool } from 'pg';
import { calculatePrice } from '../src/pricing.js';
import { itemAmount } from '../src/refunds.js';

test('Раздельные возвраты дают точную сумму заказа со скидкой', () => {
  const parts = [0, 101, 202].map(start => itemAmount(start, 101, 303n, 242n));
  assert.deepEqual(parts, [81, 80, 81]);
  assert.equal(itemAmount(0, 202, 303n, 242n), parts[0] + parts[1]);
  assert.equal(parts.reduce((sum, n) => sum + n, 0), 242);
});

test('Порог скидки, выбор большей скидки и округление', () => {
  const rub = (amountMinor: number) => ({ currency: 'RUB' as const, amountMinor });
  assert.equal(calculatePrice(rub(500_000)).discount_kopecks, 0);
  assert.equal(calculatePrice(rub(500_001)).discount_kopecks, 50_000);
  assert.equal(calculatePrice(rub(500_005)).discount_kopecks, 50_001);
  assert.equal(calculatePrice(rub(600_000), 'SALE20').total_kopecks, 480_000);
  for (const currency of ['USD', 'EUR'] as const) {
    assert.equal(calculatePrice({ currency, amountMinor: 600_000 }).discount_kopecks, 0);
    assert.equal(calculatePrice({ currency, amountMinor: 250 }, 'SALE20').total_kopecks, 200);
  }
  for (const amount of [1, 2, 3, 499_999, Number.MAX_SAFE_INTEGER]) {
    const price = calculatePrice(rub(amount), 'SALE20');
    assert.ok(price.discount_kopecks <= Math.floor(amount / 2));
    assert.equal(price.total_kopecks + price.discount_kopecks, amount);
  }
});

test('Заказы, права доступа и конкурирующие операции', async t => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Задайте TEST_DATABASE_URL для отдельной тестовой БД');
  const url = new URL(process.env.TEST_DATABASE_URL);
  const schema = 'shop_' + randomUUID().replaceAll('-', '');
  const setup = new Pool({ connectionString: url.href });
  await setup.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    try {
      await setup.query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await setup.end();
    }
  });
  url.searchParams.set('options', '-c search_path=' + schema);
  process.env.DATABASE_URL = url.href;
  const { db } = await import('../src/db.js');
  t.after(async () => { await db.end(); });
  const current = await db.query('SELECT current_schema() AS name');
  assert.equal(current.rows[0].name, schema);
  await db.query(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'));
  const { app } = await import('../src/app.js');
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await once(server, 'listening');
  const listener = server.address();
  assert.ok(listener && typeof listener !== 'string');
  const base = 'http://127.0.0.1:' + listener.port;
  const delivery_address = { region: 'ru-mow', city: 'Москва', line1: 'ул. Примерная, 1' };
  const address = { delivery_address };

  async function request(method: string, path: string, token = '', body?: unknown) {
    const response = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body)
    });
    const data = response.status === 204 ? null : await response.json() as any;
    return { status: response.status, data };
  }
  async function account(email: string): Promise<string> {
    const body = { email, password: 'test-password' };
    const region = email === 'a@example.com' || email === 'b@example.com' ? 'RU-SPE' : 'RU-MOW';
    assert.equal((await request('POST', '/auth/register', '', { ...body, region })).status, 201);
    const login = await request('POST', '/auth/login', '', body);
    assert.equal(login.status, 200);
    return login.data.token;
  }
  const invalid = await request('POST', '/auth/register', '', {
    email: 'bad@example.com', password: 'test-password', role: 'admin', region: 'RU-MOW'
  });
  assert.equal(invalid.status, 400);
  const admin = await account('admin@example.com');
  const a = await account('a@example.com');
  const b = await account('b@example.com');
  await db.query("UPDATE users SET role = 'admin' WHERE email = 'admin@example.com'");
  const product = { name: 'Книга', price_kopecks: 12999, stock: 2 };
  assert.equal((await request('POST', '/products', a, product)).status, 403);
  const created = await request('POST', '/products', admin, product);
  assert.equal(created.status, 201);
  assert.equal(created.data.currency, 'RUB');
  const id = created.data.id;
  const stock = async () => (await request('GET', '/products')).data[0].stock;
  for (const token of [a, b]) {
    assert.equal((await request('PUT', '/cart/items/' + id, token, { quantity: 2 })).status, 204);
  }
  assert.equal((await request('POST', '/orders', a)).status, 400);
  assert.equal((await request('POST', '/orders', a, {
    delivery_address: { ...delivery_address, region: ' ' }
  })).status, 400);
  const results = await Promise.all([a,b].map(token => request('POST', '/orders', token, address)));
  assert.deepEqual(results.map(r => r.status).sort(), [201,409]);
  const index = results.findIndex(r => r.status === 201);
  const [owner, other] = index === 0 ? [a,b] : [b,a];
  const order = results[index].data;
  const path = '/orders/' + order.id;
  const cancel = (url: string, actor: string, reason = 'Изменились планы') =>
    request('POST', url + '/cancel', actor, { reason });
  const startAssembly = (url: string, actor: string) =>
    request('POST', url + '/start-assembly', actor);
  assert.equal(order.total_kopecks, 25998);
  assert.equal(order.currency, 'RUB');
  assert.equal(await stock(), 0);
  assert.equal((await request('GET', '/cart', owner)).data.length, 0);
  assert.equal((await request('GET', '/cart', other)).data.length, 1);
  assert.equal((await request('GET', '/orders', other)).data.length, 0);
  assert.equal((await request('GET', path, other)).status, 404);
  assert.equal((await cancel(path, other)).status, 404);
  assert.equal((await request('POST', path + '/cancel', owner)).status, 400);
  assert.equal((await cancel(path, owner, '   ')).status, 400);
  assert.equal((await cancel(path, owner, 'а'.repeat(501))).status, 400);
  const pay = (url: string, token: string, card_token = 'card_success') =>
    request('POST', url + '/pay', token, { card_token });
  assert.equal((await pay(path, other)).status, 404);
  assert.equal((await pay(path, owner, 'card_declined')).status, 402);
  assert.equal((await request('POST', path + '/deliver', admin)).status, 409);
  const notifications = t.mock.method(console, 'info', () => {});
  const cancellations = await Promise.all([1,2].map(() => cancel(path, owner)));
  assert.deepEqual(cancellations.map(r => r.status).sort(), [200,409]);
  assert.equal(cancellations.find(r => r.status === 200)?.data.refund_id, null);
  assert.equal(notifications.mock.callCount(), 1);
  assert.match(notifications.mock.calls[0].arguments[1].message, /Изменились планы/);
  assert.equal((await startAssembly(path, admin)).status, 409);
  assert.equal(await stock(), 2);
  assert.equal((await pay(path, owner)).status, 409);

  const next = await request('POST', '/orders', other, address);
  assert.equal(next.status, 201);
  const nextPath = '/orders/' + next.data.id;
  assert.equal((await request('PATCH', '/products/' + id, admin, { price_kopecks: 10000 })).status, 200);
  const paid = await pay(nextPath, other);
  assert.equal(paid.data.status, 'paid');
  assert.equal(paid.data.payment_method, 'card');
  assert.equal(paid.data.items[0].price_kopecks, 12999);
  assert.equal((await pay(nextPath, other)).status, 409);
  assert.equal((await cancel(nextPath, owner)).status, 404);
  const cardRefund = await cancel(nextPath, other, '  Ошибка в заказе  ');
  assert.equal(cardRefund.data.cancellation_reason, 'Ошибка в заказе');
  assert.match(notifications.mock.calls[1].arguments[1].message, /Ошибка в заказе/);
  assert.equal(cardRefund.status, 200);
  assert.equal(cardRefund.data.status, 'cancelled');
  assert.equal(cardRefund.data.payment_id, paid.data.payment_id);
  assert.match(cardRefund.data.refund_id, /^[0-9a-f-]{36}$/);
  assert.ok(cardRefund.data.refunded_at);
  assert.equal(cardRefund.data.total_kopecks, 25998);
  assert.equal((await request('POST', nextPath + '/deliver', admin)).status, 409);
  assert.equal(await stock(), 2);
  assert.equal(notifications.mock.callCount(), 2);
  assert.equal(notifications.mock.calls[1].arguments[1].recipient, paid.data.user_id);
  assert.equal((await request('GET', '/orders', admin)).data.length, 2);
  assert.equal((await request('GET', '/orders', owner)).data.length, 1);

  const paypal = { method: 'paypal', approval_token: 'paypal_success' };
  const card = { method: 'card', card_token: 'card_success' };
  assert.equal((await request('PATCH', '/products/' + id, admin, { stock: 2 })).status, 200);
  async function createPaymentPath() {
    assert.equal((await request('PUT', '/cart/items/' + id, owner, { quantity: 1 })).status, 204);
    const result = await request('POST', '/orders', owner, address);
    assert.equal(result.status, 201);
    return '/orders/' + result.data.id;
  }
  const paypalPath = await createPaymentPath();
  const endpoint = paypalPath + '/pay';
  assert.equal((await request('POST', endpoint, other, paypal)).status, 404);
  assert.equal((await request('POST', endpoint, owner, { ...card, method: 'paypal' })).status, 400);
  assert.equal((await request('POST', endpoint, owner, {
    method: 'paypal', approval_token: 'paypal_declined'
  })).status, 402);
  const pending = await request('GET', paypalPath, owner);
  assert.equal(pending.data.status, 'pending');
  assert.equal(pending.data.payment_method, null);
  const captured = await request('POST', endpoint, owner, paypal);
  assert.equal(captured.status, 200);
  assert.equal(captured.data.status, 'paid');
  assert.equal(captured.data.payment_method, 'paypal');
  assert.match(captured.data.payment_id, /^CAP-/);
  assert.equal((await request('GET', paypalPath, admin)).data.payment_id, captured.data.payment_id);
  assert.equal((await request('POST', endpoint, owner, card)).status, 409);
  const refunds = await Promise.all([1,2].map(() => cancel(paypalPath, owner)));
  assert.deepEqual(refunds.map(r => r.status).sort(), [200,409]);
  const refunded = (await request('GET', paypalPath, admin)).data;
  assert.equal(refunded.status, 'cancelled');
  assert.equal(refunded.payment_method, 'paypal');
  assert.match(refunded.refund_id, /^REF-/);
  assert.equal(await stock(), 2);
  assert.equal(notifications.mock.callCount(), 3);

  const racePath = await createPaymentPath();
  const attempts = await Promise.all([card, paypal].map(body =>
    request('POST', racePath + '/pay', owner, body)
  ));
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  const winner = attempts[0].status === 200 ? 'card' : 'paypal';
  assert.equal((await request('GET', racePath, owner)).data.payment_method, winner);
  assert.equal((await request('POST', racePath + '/deliver', owner)).status, 403);
  const delivered = await request('POST', racePath + '/deliver', admin);
  assert.equal(delivered.data.status, 'delivered');
  assert.equal((await cancel(racePath, owner)).status, 409);
  assert.equal((await startAssembly(racePath, admin)).status, 409);
  assert.equal(await stock(), 1);
  assert.equal(notifications.mock.callCount(), 3);

  const last = await createPaymentPath();
  assert.equal((await pay(last, owner)).status, 200);
  const transitions = await Promise.all([
    request('POST', last + '/deliver', admin),
    cancel(last, owner)
  ]);
  assert.deepEqual(transitions.map(r => r.status).sort(), [200,409]);
  const cancelled = transitions[1].status === 200;
  const finalOrder = (await request('GET', last, owner)).data;
  assert.equal(finalOrder.status, cancelled ? 'cancelled' : 'delivered');
  assert.equal(Boolean(finalOrder.refund_id), cancelled);
  assert.equal(await stock(), cancelled ? 1 : 0);
  assert.equal(notifications.mock.callCount(), cancelled ? 4 : 3);

  const addProduct = (currency: string) => request('POST', '/products', admin, {
    ...product, name: currency, currency, price_kopecks: 105
  });
  assert.equal((await addProduct('GBP')).status, 400);
  const usd = (await addProduct('USD')).data;
  const eur = (await addProduct('EUR')).data;
  for (const item of [usd, eur]) {
    assert.equal((await request('PUT', '/cart/items/' + item.id, owner, { quantity: 2 })).status, 204);
  }
  assert.equal((await request('POST', '/orders', owner, address)).status, 409);
  const mixed = (await request('GET', '/cart', owner)).data;
  assert.deepEqual(mixed.map((item: any) => item.currency).sort(), ['EUR', 'USD']);
  assert.ok(mixed.every((item: any) => item.stock === 2 && item.quantity === 2));
  assert.equal((await request('DELETE', '/cart/items/' + eur.id, owner)).status, 204);

  for (const [item, payment] of [[usd, card], [eur, paypal]] as const) {
    const productPath = '/products/' + item.id;
    if (item.id === eur.id) {
      assert.equal((await request('PUT', '/cart/items/' + item.id, owner, { quantity: 2 })).status, 204);
    }
    const checkout = await request('POST', '/orders', owner, address);
    assert.equal(checkout.status, 201);
    assert.equal(checkout.data.currency, item.currency);
    assert.equal(checkout.data.total_kopecks, 210);
    const orderPath = '/orders/' + checkout.data.id;
    const changed = await request('PATCH', productPath, admin, { currency: 'RUB', price_kopecks: 999 });
    assert.equal(changed.data.currency, 'RUB');
    const paymentResult = await request('POST', orderPath + '/pay', owner, payment);
    assert.equal(paymentResult.data.status, 'paid');
    assert.equal(paymentResult.data.currency, item.currency);
    assert.equal(paymentResult.data.items[0].currency, item.currency);
    const refund = await cancel(orderPath, owner);
    assert.ok(refund.data.refund_id);
    assert.equal(refund.data.currency, item.currency);
    assert.equal(refund.data.total_kopecks, 210);
    const message = notifications.mock.calls.at(-1)!.arguments[1].message;
    assert.ok(message.includes('2.10 ' + item.currency));
  }
  const manager = await account('manager@example.com');
  const support = await account('support@example.com');
  for (const role of ['manager', 'support']) {
    await db.query('UPDATE users SET role = $1 WHERE email = $2', [role, role + '@example.com']);
    const escalation = await request('POST', '/auth/register', '', {
      email: 'new-' + role + '@example.com', password: 'test-password', role, region: 'RU-MOW'
    });
    assert.equal(escalation.status, 400);
  }
  const allOrders = (await request('GET', '/orders', admin)).data;
  assert.deepEqual((await request('GET', '/orders', manager)).data, allOrders);
  assert.equal((await request('GET', path, manager)).status, 200);
  assert.equal((await request('GET', nextPath, manager)).status, 200);
  assert.equal((await request('GET', '/orders', support)).status, 403);
  assert.equal((await request('GET', path, support)).status, 403);
  assert.equal((await request('GET', '/payments', owner)).status, 403);
  assert.equal((await request('GET', '/payments', manager)).status, 403);
  assert.equal((await cancel(racePath, admin)).status, 409);

  assert.equal((await request('PATCH', '/products/' + id, admin, { stock: 1 })).status, 200);
  const unpaidPath = await createPaymentPath();
  const unpaidCancel = await cancel(unpaidPath, admin);
  assert.equal(unpaidCancel.status, 200);
  assert.equal(unpaidCancel.data.refund_id, null);
  const managedPath = await createPaymentPath();
  const managedOrder = (await request('POST', managedPath + '/pay', owner, paypal)).data;
  const paymentPath = '/payments/' + managedOrder.payment_id;
  const history = await request('GET', '/payments', support);
  assert.equal(history.status, 200);
  assert.ok(history.data.some((p: any) => p.payment_id === managedOrder.payment_id));
  assert.ok(history.data.every((p: any) => p.payment_id && !('items' in p) && !('user_id' in p)));
  assert.equal((await cancel(managedPath, support)).status, 403);
  for (const actor of [support, manager]) {
    assert.equal((await request('POST', managedPath + '/deliver', actor)).status, 403);
    assert.equal((await pay(managedPath, actor)).status, 403);
  }
  assert.equal((await request('GET', paymentPath, support)).data.status, 'paid');
  const adminCancel = await cancel(managedPath, admin, 'По просьбе покупателя');
  assert.match(notifications.mock.calls.at(-1)!.arguments[1].message, /По просьбе покупателя/);
  assert.equal(adminCancel.status, 200);
  assert.match(adminCancel.data.refund_id, /^REF-/);
  assert.equal(notifications.mock.calls.at(-1)!.arguments[1].recipient, managedOrder.user_id);
  const paymentView = (await request('GET', paymentPath, support)).data;
  assert.equal(paymentView.status, 'refunded');
  assert.equal(paymentView.refund_id, adminCancel.data.refund_id);
  assert.equal(paymentView.refund_reason, 'По просьбе покупателя');
  assert.deepEqual((await request('GET', paymentPath, admin)).data, paymentView);
  for (const [currency, minimum] of [['RUB', 10000], ['USD', 200], ['EUR', 200]] as const) {
    const productPath = '/products/' + id;
    const update = await request('PATCH', productPath, admin, {
      currency, price_kopecks: minimum - 1, stock: 2
    });
    assert.equal(update.status, 200);
    const below = await createPaymentPath();
    // Изменение цены после оформления не должно разблокировать оплату.
    assert.equal((await request('PATCH', productPath, admin, { price_kopecks: minimum })).status, 200);
    for (const method of [card, paypal]) {
      const denied = await request('POST', below + '/pay', owner, method);
      assert.equal(denied.status, 409);
      assert.ok(denied.data.error.includes(currency));
    }
    const blocked = (await request('GET', below, owner)).data;
    assert.equal(blocked.status, 'pending');
    assert.equal(blocked.payment_id, null);
    assert.equal(blocked.payment_method, null);
    assert.equal((await cancel(below, owner)).status, 200);

    for (const method of [card, paypal]) {
      const exact = await createPaymentPath();
      const accepted = await request('POST', exact + '/pay', owner, method);
      assert.equal(accepted.status, 200);
      assert.equal(accepted.data.status, 'paid');
      assert.equal(accepted.data.total_kopecks, minimum);
      assert.equal(accepted.data.currency, currency);
    }
  }
  const beforeAssembly = notifications.mock.callCount();
  assert.equal((await request('PATCH', '/products/' + id, admin, {
    currency: 'RUB', price_kopecks: 10000, stock: 3
  })).status, 200);
  const assembling = await createPaymentPath();
  for (const actor of [owner, support, manager]) {
    assert.equal((await startAssembly(assembling, actor)).status, 403);
  }
  const started = await startAssembly(assembling, admin);
  assert.equal(started.status, 200);
  assert.equal(started.data.assembly_started, true);
  assert.equal(started.data.status, 'pending');
  assert.equal((await startAssembly(assembling, admin)).status, 409);
  for (const actor of [owner, admin]) {
    assert.equal((await cancel(assembling, actor)).status, 409);
  }
  assert.equal((await pay(assembling, owner)).status, 200);
  assert.equal((await cancel(assembling, owner)).status, 409);
  assert.equal((await request('POST', assembling + '/deliver', admin)).status, 200);

  const paidAssembly = await createPaymentPath();
  assert.equal((await request('POST', paidAssembly + '/pay', owner, paypal)).status, 200);
  assert.equal((await startAssembly(paidAssembly, admin)).status, 200);
  for (const actor of [owner, admin]) {
    assert.equal((await cancel(paidAssembly, actor)).status, 409);
  }
  const unchanged = (await request('GET', paidAssembly, owner)).data;
  assert.equal(unchanged.status, 'paid');
  assert.equal(unchanged.assembly_started, true);
  assert.equal(unchanged.refund_id, null);
  assert.equal(unchanged.cancellation_reason, null);
  assert.equal(notifications.mock.callCount(), beforeAssembly);

  const simultaneous = await createPaymentPath();
  assert.equal((await pay(simultaneous, owner)).status, 200);
  const competing = await Promise.all([startAssembly(simultaneous, admin), cancel(simultaneous, owner)]);
  assert.deepEqual(competing.map(r => r.status).sort(), [200, 409]);
  const assemblyWon = competing[0].status === 200;
  const result = (await request('GET', simultaneous, owner)).data;
  assert.equal(result.assembly_started, assemblyWon);
  assert.equal(result.status, assemblyWon ? 'paid' : 'cancelled');
  assert.equal(Boolean(result.refund_id), !assemblyWon);
  assert.equal(notifications.mock.callCount(), beforeAssembly + (assemblyWon ? 0 : 1));
  const catalog = (await request('GET', '/products')).data;
  assert.equal(catalog.find((p: any) => p.id === id).stock, assemblyWon ? 0 : 1);
  const promo = { ...address, promo_code: 'SALE20' };
  const cartItem = '/cart/items/' + id;
  assert.equal((await request('PATCH', '/products/' + id, admin, {
    price_kopecks: 300000, currency: 'RUB', stock: 2
  })).status, 200);
  assert.equal((await request('PUT', cartItem, owner, { quantity: 2 })).status, 204);
  assert.equal((await request('POST', '/orders', owner, { ...address, promo_code: 'BAD' })).status, 400);
  assert.equal((await request('POST', '/orders', owner, { ...address, discount_kopecks: 100 })).status, 400);
  const discounted = await request('POST', '/orders', owner, promo);
  assert.equal(discounted.status, 201);
  assert.equal(discounted.data.subtotal_kopecks, 600000);
  assert.equal(discounted.data.discount_kopecks, 120000);
  assert.equal(discounted.data.total_kopecks, 480000);
  assert.equal(discounted.data.promo_code, 'SALE20');
  const discountedPath = '/orders/' + discounted.data.id;
  const discountedPayment = await request('POST', discountedPath + '/pay', owner, paypal);
  assert.equal(discountedPayment.status, 200);
  const discountedRefund = await cancel(discountedPath, owner);
  assert.ok(discountedRefund.data.refund_id);
  assert.match(notifications.mock.calls.at(-1)!.arguments[1].message, /4800\.00 RUB/);
  const receipt = await request('GET', '/payments/' + discountedPayment.data.payment_id, support);
  assert.equal(receipt.data.total_kopecks, 480000);
  assert.equal(receipt.data.status, 'refunded');

  for (const [original, expected] of [[12499, 9999], [12500, 10000]]) {
    await request('PATCH', '/products/' + id, admin, { price_kopecks: original });
    await request('PUT', cartItem, owner, { quantity: 1 });
    const checkout = await request('POST', '/orders', owner, promo);
    assert.equal(checkout.data.total_kopecks, expected);
    const payment = await pay('/orders/' + checkout.data.id, owner);
    assert.equal(payment.status, expected < 10000 ? 409 : 200);
  }
  assert.equal((await request('PATCH', '/products/' + id, admin, {
    currency: 'RUB', price_kopecks: 12500, stock: 1
  })).status, 200);
  async function splitOrder() {
    assert.equal((await request('PUT', cartItem, owner, { quantity: 1 })).status, 204);
    const checkout = await request('POST', '/orders', owner, promo);
    assert.equal(checkout.status, 201);
    assert.equal(checkout.data.total_kopecks, 10000);
    assert.equal(checkout.data.remaining_kopecks, 10000);
    assert.deepEqual(checkout.data.payments, []);
    return '/orders/' + checkout.data.id;
  }
  const split = await splitOrder();
  for (const amount_kopecks of [0, -1, 0.5]) {
    assert.equal((await request('POST', split + '/pay', owner, { ...card, amount_kopecks })).status, 400);
  }
  const first = await request('POST', split + '/pay', owner, { ...card, amount_kopecks: 9999 });
  assert.equal(first.data.status, 'pending');
  assert.equal(first.data.paid_kopecks, 9999);
  assert.equal(first.data.remaining_kopecks, 1);
  assert.equal((await request('POST', split + '/deliver', admin)).status, 409);
  assert.equal((await request('POST', split + '/pay', owner, { ...paypal, amount_kopecks: 2 })).status, 409);
  assert.equal((await pay(split, owner, 'card_declined')).status, 402);
  const complete = await request('POST', split + '/pay', owner, paypal);
  assert.equal(complete.data.status, 'paid');
  assert.equal(complete.data.paid_kopecks, 10000);
  assert.equal(complete.data.remaining_kopecks, 0);
  assert.equal(complete.data.payments.length, 2);
  assert.equal((await pay(split, owner)).status, 409);
  const reversed = await cancel(split, admin, 'Возврат двух платежей');
  assert.equal(reversed.data.paid_kopecks, 0);
  assert.equal(reversed.data.remaining_kopecks, 0);
  assert.equal(reversed.data.payments.length, 2);
  for (const entry of reversed.data.payments) {
    const isCard = entry.payment_method === 'card';
    assert.equal(entry.amount_kopecks, isCard ? 9999 : 1);
    assert.match(entry.refund_id, isCard ? /^[0-9a-f-]{36}$/ : /^REF-/);
    const record = (await request('GET', '/payments/' + entry.payment_id, support)).data;
    assert.equal(record.amount_kopecks, entry.amount_kopecks);
    assert.equal(record.status, 'refunded');
    assert.equal(record.refund_reason, 'Возврат двух платежей');
  }
  const refundMessage = notifications.mock.calls.at(-1)!.arguments[1].message;
  assert.match(refundMessage, /99\.99 RUB/);
  assert.match(refundMessage, /0\.01 RUB/);
  assert.equal((await cancel(split, owner)).status, 409);

  const partial = await splitOrder();
  const parallel = await Promise.all([card, paypal].map(method =>
    request('POST', partial + '/pay', owner, { ...method, amount_kopecks: 6000 })
  ));
  assert.deepEqual(parallel.map(r => r.status).sort(), [200, 409]);
  const second = await request('POST', partial + '/pay', owner, { ...card, amount_kopecks: 2000 });
  assert.equal(second.data.status, 'pending');
  assert.equal(second.data.paid_kopecks, 8000);
  const partialRefund = await cancel(partial, owner);
  assert.equal(partialRefund.data.status, 'cancelled');
  assert.equal(partialRefund.data.payments.length, 2);
  assert.ok(partialRefund.data.payments.every((p: any) => p.refund_id));
  assert.equal(partialRefund.data.paid_kopecks, 0);
  assert.equal((await pay(partial, owner)).status, 409);
  assert.equal((await request('PUT', cartItem, owner, { quantity: 1 })).status, 204);
  const regional = await request('POST', '/orders', owner, {
    delivery_address: { region: ' ru-spe ', city: 'Санкт-Петербург', line1: 'Примерная ул., 2' }
  });
  assert.equal(regional.status, 201);
  assert.equal(regional.data.delivery_region, 'RU-SPE');
  const regionalPath = '/orders/' + regional.data.id;
  const regionalPayment = await pay(regionalPath, owner);
  assert.equal(regionalPayment.status, 200);
  const regionalReceipt = '/payments/' + regionalPayment.data.payment_id;
  assert.equal((await request('GET', regionalPath, other)).status, 404);
  assert.equal((await request('GET', regionalPath, owner)).status, 200);
  for (const actor of [manager, admin]) {
    const local = await request('GET', '/orders', actor);
    assert.ok(local.data.length > 0);
    assert.ok(local.data.every((o: any) => o.delivery_region === 'RU-MOW'));
    assert.equal((await request('GET', regionalPath, actor)).status, 404);
    assert.equal((await cancel(regionalPath, actor)).status, 404);
  }
  assert.equal((await startAssembly(regionalPath, admin)).status, 404);
  assert.equal((await request('POST', regionalPath + '/deliver', admin)).status, 404);
  for (const actor of [support, admin]) {
    assert.equal((await request('GET', regionalReceipt, actor)).status, 404);
    const localPayments = await request('GET', '/payments', actor);
    assert.ok(localPayments.data.every((p: any) => p.order_id !== regional.data.id));
  }
  await db.query("UPDATE users SET region = 'RU-SPE' WHERE role IN ('manager', 'support')");
  assert.equal((await request('GET', regionalPath, manager)).status, 200);
  assert.equal((await request('GET', regionalReceipt, support)).status, 200);
  assert.equal((await request('GET', paymentPath, support)).status, 404);
  const managerCancel = await cancel(regionalPath, manager, 'По заявке клиента');
  assert.equal(managerCancel.status, 200);
  assert.ok(managerCancel.data.refund_id);
  assert.equal((await request('GET', regionalReceipt, support)).data.status, 'refunded');
  assert.equal((await request('GET', path, manager)).status, 404);
  assert.equal((await request('GET', path, owner)).status, 200);
  const refundStock = async () => (await request('GET', '/products')).data.find((p: any) => p.id === id).stock;
  await request('PATCH', '/products/' + id, admin, { price_kopecks: 12500, stock: 3 });
  const makeReturnOrder = async () => {
    assert.equal((await request('PUT', cartItem, owner, { quantity: 3 })).status, 204);
    const checkout = await request('POST', '/orders', owner, promo);
    assert.equal(checkout.data.total_kopecks, 30000);
    return '/orders/' + checkout.data.id;
  };
  const returnPath = await makeReturnOrder();
  const refundUnits = (url: string, actor: string, quantity: number) =>
    request('POST', url + '/refunds', actor, {
      reason: 'Возврат товара', items: [{ product_id: id, quantity }]
    });
  assert.equal((await refundUnits(returnPath, owner, 1)).status, 403);
  assert.equal((await refundUnits(returnPath, support, 1)).status, 403);
  assert.equal((await refundUnits(returnPath, manager, 1)).status, 404);
  assert.equal((await refundUnits(returnPath, admin, 1)).status, 409);
  await db.query("UPDATE users SET region = 'RU-MOW' WHERE role IN ('manager', 'support')");
  await request('POST', returnPath + '/pay', owner, { ...card, amount_kopecks: 6000 });
  assert.equal((await refundUnits(returnPath, manager, 1)).status, 409);
  assert.equal(await refundStock(), 0);
  await request('POST', returnPath + '/pay', owner, paypal);
  await request('PATCH', '/products/' + id, admin, { price_kopecks: 999 });
  const returned = await refundUnits(returnPath, manager, 1);
  assert.equal(returned.status, 201);
  assert.equal(returned.data.status, 'paid');
  assert.equal(returned.data.items[0].returned_quantity, 1);
  assert.equal(returned.data.refunded_kopecks, 10000);
  assert.equal(returned.data.paid_kopecks, 20000);
  assert.equal(returned.data.remaining_kopecks, 0);
  assert.equal(await refundStock(), 1);
  const cardPart = returned.data.payments.find((p: any) => p.payment_method === 'card');
  const paypalPart = returned.data.payments.find((p: any) => p.payment_method === 'paypal');
  assert.equal(cardPart.refunded_kopecks, 6000);
  assert.equal(paypalPart.refunded_kopecks, 4000);
  assert.match(paypalPart.refunds[0].refund_id, /^REF-/);
  const partHistory = await request('GET', '/payments/' + paypalPart.payment_id, support);
  assert.equal(partHistory.data.status, 'partially_refunded');
  assert.equal((await refundUnits(returnPath, admin, 3)).status, 409);
  const again = await refundUnits(returnPath, admin, 1);
  assert.equal(again.data.refunds.length, 2);
  assert.equal(again.data.refunded_kopecks, 20000);
  const afterReturns = await cancel(returnPath, owner);
  assert.equal(afterReturns.data.refunded_kopecks, 30000);
  assert.equal(afterReturns.data.paid_kopecks, 0);
  assert.equal(afterReturns.data.items[0].returned_quantity, 3);
  assert.equal(await refundStock(), 3);
  assert.equal((await refundUnits(returnPath, admin, 1)).status, 409);

  await request('PATCH', '/products/' + id, admin, { price_kopecks: 12500 });
  const partialPath = await makeReturnOrder();
  await request('POST', partialPath + '/pay', owner, { ...card, amount_kopecks: 10000 });
  const concurrent = await Promise.all([admin, manager].map(actor => refundUnits(partialPath, actor, 1)));
  assert.deepEqual(concurrent.map(r => r.status).sort(), [201, 409]);
  assert.equal(await refundStock(), 1);
  const stillDue = (await request('GET', partialPath, owner)).data;
  assert.equal(stillDue.remaining_kopecks, 20000);
  assert.equal(stillDue.paid_kopecks, 0);
  assert.equal((await pay(partialPath, owner)).data.status, 'paid');
  await request('POST', partialPath + '/deliver', admin);
  const finalReturn = await refundUnits(partialPath, manager, 2);
  assert.equal(finalReturn.data.status, 'delivered');
  assert.equal(finalReturn.data.refunded_kopecks, 30000);
  assert.equal(await refundStock(), 3);
  assert.equal((await request('POST', '/auth/logout', owner)).status, 204);
  assert.equal((await request('GET', '/orders', owner)).status, 401);
});
