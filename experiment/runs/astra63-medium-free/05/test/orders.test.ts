import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { test } from 'node:test';
import { Pool } from 'pg';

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
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;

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
    assert.equal((await request('POST', '/auth/register', '', body)).status, 201);
    const login = await request('POST', '/auth/login', '', body);
    assert.equal(login.status, 200);
    return login.data.token;
  }
  const invalid = await request('POST', '/auth/register', '', {
    email: 'bad@example.com', password: 'test-password', role: 'admin'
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
  const results = await Promise.all([a,b].map(token => request('POST', '/orders', token)));
  assert.deepEqual(results.map(r => r.status).sort(), [201,409]);
  const index = results.findIndex(r => r.status === 201);
  const [owner, other] = index === 0 ? [a,b] : [b,a];
  const order = results[index].data;
  const path = '/orders/' + order.id;
  assert.equal(order.total_kopecks, 25998);
  assert.equal(order.currency, 'RUB');
  assert.equal(await stock(), 0);
  assert.equal((await request('GET', '/cart', owner)).data.length, 0);
  assert.equal((await request('GET', '/cart', other)).data.length, 1);
  assert.equal((await request('GET', '/orders', other)).data.length, 0);
  assert.equal((await request('GET', path, other)).status, 404);
  assert.equal((await request('POST', path + '/cancel', other)).status, 404);
  const pay = (url: string, token: string, card_token = 'card_success') =>
    request('POST', url + '/pay', token, { card_token });
  assert.equal((await pay(path, other)).status, 404);
  assert.equal((await pay(path, owner, 'card_declined')).status, 402);
  assert.equal((await request('POST', path + '/deliver', admin)).status, 409);
  const notifications = t.mock.method(console, 'info', () => {});
  const cancellations = await Promise.all([1,2].map(() => request('POST', path + '/cancel', owner)));
  assert.deepEqual(cancellations.map(r => r.status).sort(), [200,409]);
  assert.equal(cancellations.find(r => r.status === 200)?.data.refund_id, null);
  assert.equal(notifications.mock.callCount(), 1);
  assert.equal(await stock(), 2);
  assert.equal((await pay(path, owner)).status, 409);

  const next = await request('POST', '/orders', other);
  assert.equal(next.status, 201);
  const nextPath = '/orders/' + next.data.id;
  assert.equal((await request('PATCH', '/products/' + id, admin, { price_kopecks: 10000 })).status, 200);
  const paid = await pay(nextPath, other);
  assert.equal(paid.data.status, 'paid');
  assert.equal(paid.data.payment_method, 'card');
  assert.equal(paid.data.items[0].price_kopecks, 12999);
  assert.equal((await pay(nextPath, other)).status, 409);
  assert.equal((await request('POST', nextPath + '/cancel', owner)).status, 404);
  const cardRefund = await request('POST', nextPath + '/cancel', other);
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
    const result = await request('POST', '/orders', owner);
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
  const refunds = await Promise.all([1,2].map(() => request('POST', paypalPath + '/cancel', owner)));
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
  assert.equal((await request('POST', racePath + '/cancel', owner)).status, 409);
  assert.equal(await stock(), 1);
  assert.equal(notifications.mock.callCount(), 3);

  const last = await createPaymentPath();
  assert.equal((await pay(last, owner)).status, 200);
  const transitions = await Promise.all([
    request('POST', last + '/deliver', admin),
    request('POST', last + '/cancel', owner)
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
  assert.equal((await request('POST', '/orders', owner)).status, 409);
  const mixed = (await request('GET', '/cart', owner)).data;
  assert.deepEqual(mixed.map((item: any) => item.currency).sort(), ['EUR', 'USD']);
  assert.ok(mixed.every((item: any) => item.stock === 2 && item.quantity === 2));
  assert.equal((await request('DELETE', '/cart/items/' + eur.id, owner)).status, 204);

  for (const [item, payment] of [[usd, card], [eur, paypal]] as const) {
    const productPath = '/products/' + item.id;
    if (item.id === eur.id) {
      assert.equal((await request('PUT', '/cart/items/' + item.id, owner, { quantity: 2 })).status, 204);
    }
    const checkout = await request('POST', '/orders', owner);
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
    const refund = await request('POST', orderPath + '/cancel', owner);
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
      email: 'new-' + role + '@example.com', password: 'test-password', role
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
  assert.equal((await request('POST', racePath + '/cancel', admin)).status, 409);

  assert.equal((await request('PATCH', '/products/' + id, admin, { stock: 1 })).status, 200);
  const unpaidPath = await createPaymentPath();
  const unpaidCancel = await request('POST', unpaidPath + '/cancel', admin);
  assert.equal(unpaidCancel.status, 200);
  assert.equal(unpaidCancel.data.refund_id, null);
  const managedPath = await createPaymentPath();
  const managedOrder = (await request('POST', managedPath + '/pay', owner, paypal)).data;
  const paymentPath = '/payments/' + managedOrder.payment_id;
  const history = await request('GET', '/payments', support);
  assert.equal(history.status, 200);
  assert.ok(history.data.some((p: any) => p.payment_id === managedOrder.payment_id));
  assert.ok(history.data.every((p: any) => p.payment_id && !('items' in p) && !('user_id' in p)));
  for (const actor of [support, manager]) {
    assert.equal((await request('POST', managedPath + '/cancel', actor)).status, 403);
    assert.equal((await request('POST', managedPath + '/deliver', actor)).status, 403);
    assert.equal((await pay(managedPath, actor)).status, 403);
  }
  assert.equal((await request('GET', paymentPath, support)).data.status, 'paid');
  const adminCancel = await request('POST', managedPath + '/cancel', admin);
  assert.equal(adminCancel.status, 200);
  assert.match(adminCancel.data.refund_id, /^REF-/);
  assert.equal(notifications.mock.calls.at(-1)!.arguments[1].recipient, managedOrder.user_id);
  const paymentView = (await request('GET', paymentPath, support)).data;
  assert.equal(paymentView.status, 'refunded');
  assert.equal(paymentView.refund_id, adminCancel.data.refund_id);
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
    assert.equal((await request('POST', below + '/cancel', owner)).status, 200);

    for (const method of [card, paypal]) {
      const exact = await createPaymentPath();
      const accepted = await request('POST', exact + '/pay', owner, method);
      assert.equal(accepted.status, 200);
      assert.equal(accepted.data.status, 'paid');
      assert.equal(accepted.data.total_kopecks, minimum);
      assert.equal(accepted.data.currency, currency);
    }
  }
  assert.equal((await request('POST', '/auth/logout', owner)).status, 204);
  assert.equal((await request('GET', '/orders', owner)).status, 401);
});
