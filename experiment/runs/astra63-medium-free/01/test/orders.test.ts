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
  const cancellations = await Promise.all([1,2].map(() => request('POST', path + '/cancel', owner)));
  assert.deepEqual(cancellations.map(r => r.status).sort(), [200,409]);
  assert.equal(await stock(), 2);
  assert.equal((await pay(path, owner)).status, 409);

  const next = await request('POST', '/orders', other);
  assert.equal(next.status, 201);
  const nextPath = '/orders/' + next.data.id;
  assert.equal((await request('PATCH', '/products/' + id, admin, { price_kopecks: 100 })).status, 200);
  const paid = await pay(nextPath, other);
  assert.equal(paid.data.status, 'paid');
  assert.equal(paid.data.payment_method, 'card');
  assert.equal(paid.data.items[0].price_kopecks, 12999);
  assert.equal((await pay(nextPath, other)).status, 409);
  assert.equal((await request('POST', nextPath + '/cancel', other)).status, 409);
  assert.equal(await stock(), 0);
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
  assert.equal((await request('POST', paypalPath + '/cancel', owner)).status, 409);

  const racePath = await createPaymentPath();
  const attempts = await Promise.all([card, paypal].map(body =>
    request('POST', racePath + '/pay', owner, body)
  ));
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  const winner = attempts[0].status === 200 ? 'card' : 'paypal';
  assert.equal((await request('GET', racePath, owner)).data.payment_method, winner);
  assert.equal((await request('POST', '/auth/logout', owner)).status, 204);
  assert.equal((await request('GET', '/orders', owner)).status, 401);
});
