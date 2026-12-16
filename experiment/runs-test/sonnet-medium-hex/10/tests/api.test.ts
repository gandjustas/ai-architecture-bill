import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createPool } from '../src/shared/infrastructure/db';
import { buildApp, migrate } from '../src/main/compose';
import { StubPaymentGateway } from '../src/payments/infrastructure/StubPaymentGateway';
import { StubPayPalApi } from '../src/payments/infrastructure/processors';

const cardGateway = new StubPaymentGateway();
const paypalApi = new StubPayPalApi();

const pool = createPool(process.env.DATABASE_URL);
let server: Server;
let base: string;
let registerUser: ReturnType<typeof buildApp>['registerUser'];
let notifier: ReturnType<typeof buildApp>['notifier'];

before(async () => {
  await migrate(pool);
  const built = buildApp({ pool, tokenSecret: 'test-secret', cardGateway, paypalApi });
  registerUser = built.registerUser;
  notifier = built.notifier as any;
  server = built.app.listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(async () => { server.close(); await pool.end(); });
beforeEach(async () => {
  await pool.query('TRUNCATE users, products, cart_items, orders, order_items, payments, refunds CASCADE');
  (notifier as any).sent.length = 0;
  cardGateway.charges.length = cardGateway.refunds.length = 0;
  paypalApi.refunds.length = 0;
});

async function api(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function customer(email = 'buyer@example.com') {
  await api('POST', '/auth/register', undefined, { email, password: 'password123' });
  return (await api('POST', '/auth/login', undefined, { email, password: 'password123' })).body.token as string;
}
async function admin() {
  await registerUser.execute({ email: 'admin@example.com', password: 'adminpass1', role: 'admin', region: 'msk' });
  return (await api('POST', '/auth/login', undefined, { email: 'admin@example.com', password: 'adminpass1' })).body.token as string;
}
async function product(adminToken: string, stock = 10, priceCents = 15050, name = 'Widget', currency?: string) {
  const r = await api('POST', '/products', adminToken, { name, priceCents, stock, currency });
  assert.equal(r.status, 201);
  return r.body.id as string;
}
const ADDR = { region: 'MSK', city: 'Moscow', street: 'Tverskaya 1' };
const CARD = { number: '4242 4242 4242 4242', expMonth: 12, expYear: new Date().getFullYear() + 2, cvc: '123' };
const stockOf = async (id: string) => (await api('GET', `/products/${id}`)).body.stock as number;

async function orderFor(buyer: string, pid: string, qty: number) {
  await api('POST', '/cart/items', buyer, { productId: pid, quantity: qty });
  const r = await api('POST', '/orders', buyer, { address: ADDR });
  assert.equal(r.status, 201);
  return r.body;
}

test('registration and login', async () => {
  const r = await api('POST', '/auth/register', undefined, { email: 'A@Example.com', password: 'password123' });
  assert.equal(r.status, 201);
  assert.equal(r.body.role, 'customer');
  assert.equal(r.body.passwordHash, undefined);
  assert.equal((await api('POST', '/auth/register', undefined, { email: 'a@example.com', password: 'password123' })).status, 409);
  assert.equal((await api('POST', '/auth/register', undefined, { email: 'bad', password: 'password123' })).status, 400);
  assert.equal((await api('POST', '/auth/register', undefined, { email: 'b@example.com', password: 'short' })).status, 400);
  assert.equal((await api('POST', '/auth/login', undefined, { email: 'a@example.com', password: 'wrongpass1' })).status, 401);
  const ok = await api('POST', '/auth/login', undefined, { email: 'a@example.com', password: 'password123' });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.token);
});

test('registration cannot grant admin role', async () => {
  const r = await api('POST', '/auth/register', undefined, { email: 'x@example.com', password: 'password123', role: 'admin', region: 'msk' });
  assert.equal(r.body.role, 'customer');
});

test('protected endpoints require a valid token', async () => {
  assert.equal((await api('GET', '/cart')).status, 401);
  assert.equal((await api('GET', '/orders', 'garbage')).status, 401);
  assert.equal((await api('POST', '/products', undefined, { name: 'x', priceCents: 1, stock: 1 })).status, 401);
});

test('catalog: only admin manages products; price in kopecks and stock validated', async () => {
  const a = await admin();
  const c = await customer();
  assert.equal((await api('POST', '/products', c, { name: 'x', priceCents: 100, stock: 1 })).status, 403);
  assert.equal((await api('POST', '/products', a, { name: 'x', priceCents: 10.5, stock: 1 })).status, 400);
  assert.equal((await api('POST', '/products', a, { name: 'x', priceCents: 100, stock: -1 })).status, 400);
  const id = await product(a, 5, 9999, 'Mug');
  const got = await api('GET', `/products/${id}`);
  assert.equal(got.body.priceCents, 9999);
  assert.equal(got.body.stock, 5);
  assert.equal((await api('GET', '/products')).body.length, 1);
  assert.equal((await api('PATCH', `/products/${id}`, c, { stock: 100 })).status, 403);
  const upd = await api('PATCH', `/products/${id}`, a, { stock: 7, priceCents: 5000 });
  assert.equal(upd.body.stock, 7);
  assert.equal(upd.body.priceCents, 5000);
  assert.equal((await api('GET', '/products/not-a-uuid')).status, 404);
});

test('cart: add, accumulate, view totals, remove; carts are per user', async () => {
  const a = await admin();
  const c1 = await customer('c1@example.com');
  const c2 = await customer('c2@example.com');
  const pid = await product(a, 10, 15050);
  await api('POST', '/cart/items', c1, { productId: pid, quantity: 2 });
  const cart = await api('POST', '/cart/items', c1, { productId: pid, quantity: 1 });
  assert.equal(cart.body.items[0].quantity, 3);
  assert.equal(cart.body.totalCents, 45150);
  assert.equal((await api('GET', '/cart', c2)).body.items.length, 0);
  assert.equal((await api('POST', '/cart/items', c1, { productId: pid, quantity: 0 })).status, 400);
  assert.equal((await api('POST', '/cart/items', c1, { productId: '00000000-0000-4000-8000-000000000000', quantity: 1 })).status, 404);
  assert.equal((await api('DELETE', `/cart/items/${pid}`, c1)).body.items.length, 0);
  assert.equal((await api('DELETE', `/cart/items/${pid}`, c1)).status, 404);
});

test('checkout: creates order, deducts stock, empties cart, snapshots prices', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 15050);
  const order = await orderFor(c, pid, 3);
  assert.equal(order.status, 'pending');
  assert.equal(order.totalCents, 45150);
  assert.equal(order.items[0].priceCents, 15050);
  assert.equal(await stockOf(pid), 7);
  assert.equal((await api('GET', '/cart', c)).body.items.length, 0);
  await api('PATCH', `/products/${pid}`, a, { priceCents: 1 });
  assert.equal((await api('GET', `/orders/${order.id}`, c)).body.totalCents, 45150);
});

test('checkout: empty cart and insufficient stock are rejected without side effects', async () => {
  const a = await admin();
  const c = await customer();
  assert.equal((await api('POST', '/orders', c, { address: ADDR })).status, 400);
  const p1 = await product(a, 5, 10000, 'A');
  const p2 = await product(a, 1, 10000, 'B');
  await api('POST', '/cart/items', c, { productId: p1, quantity: 3 });
  await api('POST', '/cart/items', c, { productId: p2, quantity: 2 });
  const r = await api('POST', '/orders', c, { address: ADDR });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'insufficient_stock');
  assert.equal(await stockOf(p1), 5); // all-or-nothing
  assert.equal(await stockOf(p2), 1);
  assert.equal((await api('GET', '/orders', c)).body.length, 0);
  assert.equal((await api('GET', '/cart', c)).body.items.length, 2);
});

test('concurrent checkouts never oversell', async () => {
  const a = await admin();
  const pid = await product(a, 3, 10000);
  const buyers = await Promise.all([1, 2, 3, 4, 5].map((i) => customer(`k${i}@example.com`)));
  for (const b of buyers) await api('POST', '/cart/items', b, { productId: pid, quantity: 1 });
  const results = await Promise.all(buyers.map((b) => api('POST', '/orders', b, { address: ADDR })));
  assert.equal(results.filter((r) => r.status === 201).length, 3);
  assert.equal(results.filter((r) => r.status === 409).length, 2);
  assert.equal(await stockOf(pid), 0);
});

test('payment: success marks order paid; declined card keeps it pending; validation', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 15050);
  const order = await orderFor(c, pid, 2);

  assert.equal((await api('POST', `/orders/${order.id}/pay`, c, { card: { ...CARD, number: '1234567890123456' } })).status, 400);
  assert.equal((await api('POST', `/orders/${order.id}/pay`, c, {})).status, 400);

  const declined = await api('POST', `/orders/${order.id}/pay`, c, { card: { ...CARD, number: '4000000000000002' } });
  assert.equal(declined.status, 402);
  assert.equal((await api('GET', `/orders/${order.id}`, c)).body.status, 'pending');

  const paid = await api('POST', `/orders/${order.id}/pay`, c, { method: 'card', card: CARD });
  assert.equal(paid.status, 201);
  assert.equal(paid.body.status, 'succeeded');
  assert.equal(paid.body.amountCents, 30100);
  assert.equal(paid.body.cardLast4, '4242');
  assert.equal(JSON.stringify(paid.body).includes('4242424242424242'), false);
  assert.equal((await api('GET', `/orders/${order.id}`, c)).body.status, 'paid');
  assert.equal((await api('POST', `/orders/${order.id}/pay`, c, { method: 'card', card: CARD })).status, 409); // no double payment
});

test('payment: only the owner can pay', async () => {
  const a = await admin();
  const c = await customer('o@example.com');
  const other = await customer('x@example.com');
  const order = await orderFor(c, await product(a), 1);
  assert.equal((await api('POST', `/orders/${order.id}/pay`, other, { method: 'card', card: CARD })).status, 404);
  assert.equal((await api('POST', `/orders/${order.id}/pay`, a, { method: 'card', card: CARD })).status, 404);
});

test('cancel: unpaid order is cancelled and stock returned; cannot cancel twice', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 10000);
  const o1 = await orderFor(c, pid, 4);
  assert.equal(await stockOf(pid), 6);
  const cancelled = await api('POST', `/orders/${o1.id}/cancel`, c, { reason: "changed my mind" });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'cancelled');
  assert.equal(await stockOf(pid), 10);
  assert.equal((await api('POST', `/orders/${o1.id}/cancel`, c, { reason: "changed my mind" })).status, 409);
  assert.equal(await stockOf(pid), 10); // not returned twice
  assert.equal((await api('POST', `/orders/${o1.id}/pay`, c, { method: 'card', card: CARD })).status, 409);

  assert.equal(notifier.sent.length, 1);
});

test('cancel: other customers cannot cancel; concurrent cancels return stock once', async () => {
  const a = await admin();
  const c = await customer('o@example.com');
  const other = await customer('x@example.com');
  const pid = await product(a, 10, 10000);
  const o = await orderFor(c, pid, 5);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, other, { reason: "changed my mind" })).status, 404);
  const rs = await Promise.all([1, 2, 3].map(() => api('POST', `/orders/${o.id}/cancel`, c, { reason: "changed my mind" })));
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
  assert.equal(await stockOf(pid), 10);
});

test('concurrent pay and cancel end in one consistent state', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 10000);
  const o = await orderFor(c, pid, 5);
  const [pay, cancel] = await Promise.all([
    api('POST', `/orders/${o.id}/pay`, c, { method: 'card', card: CARD }),
    api('POST', `/orders/${o.id}/cancel`, c, { reason: "changed my mind" })
  ]);
  const final = (await api('GET', `/orders/${o.id}`, c)).body.status;
  if (final === 'paid') { assert.equal(pay.status, 201); assert.equal(cancel.status, 409); assert.equal(await stockOf(pid), 5); }
  else { assert.equal(final, 'cancelled'); assert.equal(cancel.status, 200); assert.equal(await stockOf(pid), 10);
    // paid first and cancelled afterwards => must be refunded; cancelled first => payment must not succeed
    const refunds = (await pool.query('SELECT 1 FROM refunds')).rowCount;
    assert.equal(refunds, pay.status === 201 ? 1 : 0);
  }
});

test('orders visibility: customer sees only own, admin sees all', async () => {
  const a = await admin();
  const c1 = await customer('c1@example.com');
  const c2 = await customer('c2@example.com');
  const pid = await product(a, 10, 10000);
  const o1 = await orderFor(c1, pid, 1);
  await orderFor(c2, pid, 1);
  const mine = await api('GET', '/orders', c1);
  assert.equal(mine.body.length, 1);
  assert.equal(mine.body[0].id, o1.id);
  assert.equal((await api('GET', '/orders', a)).body.length, 2);
  assert.equal((await api('GET', `/orders/${o1.id}`, c2)).status, 404);
  assert.equal((await api('GET', `/orders/${o1.id}`, a)).status, 200);
  assert.equal((await api('GET', '/orders/not-a-uuid', c1)).status, 404);
});

test('admin can cancel a customer order', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 10000);
  const o = await orderFor(c, pid, 2);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, a, { reason: "changed my mind" })).status, 200);
  assert.equal(await stockOf(pid), 10);
});

test('payment via PayPal: success, decline, validation, unknown method', async () => {
  const a = await admin();
  const c = await customer();
  const order = await orderFor(c, await product(a, 10, 15050), 2);
  const pay = (body: unknown) => api('POST', `/orders/${order.id}/pay`, c, body);

  assert.equal((await pay({ method: 'bitcoin' })).status, 400);
  assert.equal((await pay({ method: 'paypal' })).status, 400);
  assert.equal((await pay({ method: 'paypal', paypal: { email: 'nope' } })).status, 400);

  const declined = await pay({ method: 'paypal', paypal: { email: 'declined@example.com' } });
  assert.equal(declined.status, 402);
  assert.equal((await api('GET', `/orders/${order.id}`, c)).body.status, 'pending');

  const ok = await pay({ method: 'paypal', paypal: { email: 'Payer@Example.com' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.method, 'paypal');
  assert.equal(ok.body.status, 'succeeded');
  assert.equal(ok.body.amountCents, 30100);
  assert.equal(ok.body.payerEmail, 'payer@example.com');
  assert.equal((await api('GET', `/orders/${order.id}`, c)).body.status, 'paid');
  assert.equal((await pay({ method: 'card', card: CARD })).status, 409); // already paid, any method
  const rows = await pool.query('SELECT method, status FROM payments WHERE order_id=$1 ORDER BY created_at', [order.id]);
  assert.deepEqual(rows.rows.map((r) => `${r.method}:${r.status}`), ['paypal:failed', 'paypal:succeeded']);
});

test('payment: card remains default method and explicit method=card works', async () => {
  const a = await admin();
  const c = await customer();
  const order = await orderFor(c, await product(a), 1);
  const r = await api('POST', `/orders/${order.id}/pay`, c, { method: 'card', card: CARD });
  assert.equal(r.status, 201);
  assert.equal(r.body.method, 'card');
  assert.equal(r.body.cardLast4, '4242');
});


const sentFor = () => (notifier as any).sent as { userId: string; subject: string; body: string }[];

for (const [label, payBody] of [
  ['card', { method: 'card', card: CARD }],
  ['paypal', { method: 'paypal', paypal: { email: 'p@example.com' } }]
] as const) {
  test(`cancel paid order (${label}): refund via same provider, stock returned, customer notified`, async () => {
    const a = await admin();
    const c = await customer();
    const pid = await product(a, 10, 15050);
    const o = await orderFor(c, pid, 2);
    assert.equal((await api('POST', `/orders/${o.id}/pay`, c, payBody)).status, 201);
    assert.equal(await stockOf(pid), 8);
    const r = await api('POST', `/orders/${o.id}/cancel`, c, { reason: "changed my mind" });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'cancelled');
    assert.equal(await stockOf(pid), 10);
    const refunds = await pool.query('SELECT * FROM refunds WHERE order_id=$1', [o.id]);
    assert.equal(refunds.rows.length, 1);
    assert.equal(refunds.rows[0].method, label);
    assert.equal(Number(refunds.rows[0].amount_cents), 30100);
    assert.equal((await pool.query('SELECT status FROM payments WHERE order_id=$1', [o.id])).rows[0].status, 'refunded');
    const mail = sentFor().filter((m) => m.subject === 'Order cancelled');
    assert.equal(mail.length, 1);
    assert.match(mail[0].body, /301\.00/);
    // second cancel is rejected: no second refund, stock not returned twice
    assert.equal((await api('POST', `/orders/${o.id}/cancel`, c, { reason: "changed my mind" })).status, 409);
    assert.equal((await pool.query('SELECT 1 FROM refunds WHERE order_id=$1', [o.id])).rowCount, 1);
    assert.equal(await stockOf(pid), 10);
  });
}

test('delivery: only admin marks paid order delivered; delivered order cannot be cancelled', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 10000);
  const o = await orderFor(c, pid, 2);
  assert.equal((await api('POST', `/orders/${o.id}/deliver`, a)).status, 409); // not paid yet
  await api('POST', `/orders/${o.id}/pay`, c, { method: 'card', card: CARD });
  assert.equal((await api('POST', `/orders/${o.id}/deliver`, c)).status, 403);
  const d = await api('POST', `/orders/${o.id}/deliver`, a);
  assert.equal(d.status, 200);
  assert.equal(d.body.status, 'delivered');
  assert.equal((await api('GET', `/orders/${o.id}`, c)).body.status, 'delivered');
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, c, { reason: "changed my mind" })).status, 409);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, a, { reason: "changed my mind" })).status, 409);
  assert.equal((await api('POST', `/orders/${o.id}/deliver`, a)).status, 409);
  assert.equal(await stockOf(pid), 8);
  assert.equal((await pool.query('SELECT 1 FROM refunds')).rowCount, 0);
});

test('admin can cancel a paid order of a customer with refund', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 5, 10000);
  const o = await orderFor(c, pid, 1);
  await api('POST', `/orders/${o.id}/pay`, c, { method: 'paypal', paypal: { email: 'p@example.com' } });
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, a, { reason: "changed my mind" })).status, 200);
  assert.equal((await pool.query('SELECT 1 FROM refunds')).rowCount, 1);
  assert.equal(await stockOf(pid), 5);
});

test('currency: product has a currency (RUB by default), only RUB/USD/EUR allowed', async () => {
  const a = await admin();
  const id = await product(a);
  assert.equal((await api('GET', `/products/${id}`)).body.currency, 'RUB');
  const usd = await product(a, 5, 1999, 'Gadget', 'USD');
  assert.equal((await api('GET', `/products/${usd}`)).body.currency, 'USD');
  assert.equal((await api('POST', '/products', a, { name: 'x', priceCents: 1, stock: 1, currency: 'GBP' })).status, 400);
  assert.equal((await api('PATCH', `/products/${id}`, a, { currency: 'EUR' })).body.currency, 'EUR');
  assert.equal((await api('PATCH', `/products/${id}`, a, { currency: 'XXX' })).status, 400);
});

test('currency: cart and order cannot mix currencies', async () => {
  const a = await admin();
  const c = await customer();
  const rub = await product(a, 5, 10000, 'R', 'RUB');
  const usd = await product(a, 5, 10000, 'U', 'USD');
  const eur = await product(a, 5, 10000, 'E', 'EUR');
  const first = await api('POST', '/cart/items', c, { productId: usd, quantity: 1 });
  assert.equal(first.body.currency, 'USD');
  const mixed = await api('POST', '/cart/items', c, { productId: rub, quantity: 1 });
  assert.equal(mixed.status, 409);
  assert.equal(mixed.body.error.code, 'currency_mismatch');
  assert.equal((await api('POST', '/cart/items', c, { productId: eur, quantity: 1 })).status, 409);
  assert.equal((await api('POST', '/cart/items', c, { productId: usd, quantity: 2 })).status, 201);
  const o = await api('POST', '/orders', c, { address: ADDR });
  assert.equal(o.status, 201);
  assert.equal(o.body.currency, 'USD');
  assert.equal(o.body.items[0].currency, 'USD');
  // after checkout the cart is empty and another currency may be used
  assert.equal((await api('POST', '/cart/items', c, { productId: rub, quantity: 1 })).status, 201);
});

test('currency: checkout rejects a cart that became mixed (price currency changed); no stock lost', async () => {
  const a = await admin();
  const c = await customer();
  const p1 = await product(a, 5, 10000, 'A', 'RUB');
  const p2 = await product(a, 5, 10000, 'B', 'RUB');
  await api('POST', '/cart/items', c, { productId: p1, quantity: 1 });
  await api('POST', '/cart/items', c, { productId: p2, quantity: 1 });
  await api('PATCH', `/products/${p2}`, a, { currency: 'USD' });
  const r = await api('POST', '/orders', c, { address: ADDR });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'currency_mismatch');
  assert.equal(await stockOf(p1), 5);
  assert.equal(await stockOf(p2), 5);
});

for (const [label, payBody] of [
  ['card', { method: 'card', card: CARD }],
  ['paypal', { method: 'paypal', paypal: { email: 'p@example.com' } }]
] as const) {
  test(`currency: ${label} payment and refund happen in the order currency`, async () => {
    const a = await admin();
    const c = await customer();
    const pid = await product(a, 5, 2500, 'Euro thing', 'EUR');
    const o = await orderFor(c, pid, 2);
    const paid = await api('POST', `/orders/${o.id}/pay`, c, payBody);
    assert.equal(paid.status, 201);
    assert.equal(paid.body.currency, 'EUR');
    assert.equal(paid.body.amountCents, 5000);
    assert.equal((await pool.query('SELECT currency FROM payments WHERE order_id=$1', [o.id])).rows[0].currency, 'EUR');
    if (label === 'card') assert.deepEqual(cardGateway.charges, [{ amountCents: 5000, currency: 'EUR' }]);
    assert.equal((await api('POST', `/orders/${o.id}/cancel`, c, { reason: "changed my mind" })).status, 200);
    const refund = (await pool.query('SELECT * FROM refunds WHERE order_id=$1', [o.id])).rows[0];
    assert.equal(refund.currency, 'EUR');
    assert.equal(Number(refund.amount_cents), 5000);
    if (label === 'card') assert.equal(cardGateway.refunds[0].currency, 'EUR');
    else assert.deepEqual([paypalApi.refunds[0].currency, paypalApi.refunds[0].value], ['EUR', '50.00']);
    assert.match(sentFor().at(-1)!.body, /50.00 EUR/);
  });
}

async function staff(role: 'manager' | 'support' | 'admin', region = 'msk') {
  const email = `${role}-${region}@example.com`;
  await registerUser.execute({ email, password: 'staffpass1', role, region });
  return (await api('POST', '/auth/login', undefined, { email, password: 'staffpass1' })).body.token as string;
}
const PAYPAL = { method: 'paypal', paypal: { email: 'p@example.com' } };

test('roles: only admin creates staff accounts', async () => {
  const a = await admin();
  const c = await customer();
  assert.equal((await api('POST', '/users', c, { email: 'm@example.com', password: 'password123', role: 'manager' })).status, 403);
  assert.equal((await api('POST', '/users', undefined, { email: 'm@example.com', password: 'password123', role: 'manager' })).status, 401);
  assert.equal((await api('POST', '/users', a, { email: 'm@example.com', password: 'password123', role: 'root' })).status, 400);
  const r = await api('POST', '/users', a, { email: 'm@example.com', password: 'password123', role: 'support', region: 'msk' });
  assert.equal(r.status, 201);
  assert.equal(r.body.role, 'support');
  const login = await api('POST', '/auth/login', undefined, { email: 'm@example.com', password: 'password123' });
  assert.equal(login.body.user.role, 'support');
});

test('roles: manager sees all orders but cannot cancel or deliver them; customer sees only own', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c1 = await customer('c1@example.com');
  const c2 = await customer('c2@example.com');
  const pid = await product(a, 10, 10000);
  const o1 = await orderFor(c1, pid, 1);
  const o2 = await orderFor(c2, pid, 1);
  assert.equal((await api('GET', '/orders', m)).body.length, 2);
  assert.equal((await api('GET', `/orders/${o1.id}`, m)).status, 200);
  assert.equal((await api('GET', '/orders', c1)).body.length, 1);
  assert.equal((await api('GET', `/orders/${o2.id}`, c1)).status, 404);
  assert.equal((await api('POST', `/orders/${o1.id}/cancel`, m, { reason: "changed my mind" })).status, 403);
  assert.equal((await api('POST', `/orders/${o1.id}/deliver`, m)).status, 403);
  assert.equal((await api('GET', `/orders/${o1.id}`, c1)).body.status, 'pending');
  assert.equal(await stockOf(pid), 8);
  // admin cancels any order, including a paid one of another customer
  await api('POST', `/orders/${o2.id}/pay`, c2, PAYPAL);
  assert.equal((await api('POST', `/orders/${o1.id}/cancel`, a, { reason: "changed my mind" })).status, 200);
  assert.equal((await api('POST', `/orders/${o2.id}/cancel`, a, { reason: "changed my mind" })).status, 200);
  assert.equal(await stockOf(pid), 10);
});

test('roles: support sees all payments but cannot refund; others see only own payments', async () => {
  const a = await admin();
  const s = await staff('support');
  const m = await staff('manager');
  const c1 = await customer('c1@example.com');
  const c2 = await customer('c2@example.com');
  const pid = await product(a, 10, 10000);
  const o1 = await orderFor(c1, pid, 1);
  const o2 = await orderFor(c2, pid, 1);
  await api('POST', `/orders/${o1.id}/pay`, c1, PAYPAL);
  await api('POST', `/orders/${o2.id}/pay`, c2, { method: 'card', card: CARD });

  assert.equal((await api('GET', '/payments', s)).body.length, 2);
  assert.equal((await api('GET', `/orders/${o1.id}/payments`, s)).body.length, 1);
  assert.equal((await api('GET', '/payments', a)).body.length, 2);
  const own = await api('GET', '/payments', c1);
  assert.equal(own.body.length, 1);
  assert.equal(own.body[0].orderId, o1.id);
  assert.equal((await api('GET', '/payments', m)).body.length, 0);
  assert.equal((await api('GET', `/orders/${o2.id}/payments`, c1)).body.length, 0);
  assert.equal((await api('GET', '/payments')).status, 401);
  assert.equal(JSON.stringify((await api('GET', '/payments', s)).body).includes('4242424242424242'), false);

  // support cannot refund: cancelling a customer's paid order is forbidden, nothing changes
  assert.equal((await api('POST', `/orders/${o1.id}/cancel`, s, { reason: "changed my mind" })).status, 404); // support cannot even see it
  assert.equal((await api('GET', `/orders/${o1.id}`, c1)).body.status, 'paid');
  assert.equal((await pool.query('SELECT 1 FROM refunds')).rowCount, 0);
  assert.equal(await stockOf(pid), 8);
  // support has no access to other people's orders either
  assert.equal((await api('GET', '/orders', s)).body.length, 0);
  assert.equal((await api('GET', `/orders/${o1.id}`, s)).status, 404);
});

test('roles: support user cannot trigger a refund even for an order of their own', async () => {
  const a = await admin();
  const s = await staff('support');
  const pid = await product(a, 5, 10000);
  const o = await orderFor(s, pid, 1);
  await api('POST', `/orders/${o.id}/pay`, s, PAYPAL);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, s, { reason: "changed my mind" })).status, 403);
  assert.equal((await pool.query('SELECT 1 FROM refunds')).rowCount, 0);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, a, { reason: "changed my mind" })).status, 200);
});

test('minimum payable amount: 100 RUB / 2 USD / 2 EUR (boundary inclusive), checked for every method', async () => {
  const a = await admin();
  const c = await customer();
  const cases: [string, number, boolean][] = [
    ['RUB', 9999, false], ['RUB', 10000, true],
    ['USD', 199, false], ['USD', 200, true],
    ['EUR', 199, false], ['EUR', 200, true]
  ];
  for (const [currency, priceCents, payable] of cases) {
    const pid = await product(a, 10, priceCents, `P-${currency}-${priceCents}`, currency);
    const o = await orderFor(c, pid, 1);
    for (const body of [{ method: 'card', card: CARD }, PAYPAL]) {
      if (payable) continue;
      const r = await api('POST', `/orders/${o.id}/pay`, c, body);
      assert.equal(r.status, 409, `${currency} ${priceCents}`);
      assert.equal(r.body.error.code, 'amount_below_minimum');
    }
    const r = await api('POST', `/orders/${o.id}/pay`, c, { method: 'card', card: CARD });
    assert.equal(r.status, payable ? 201 : 409, `${currency} ${priceCents}`);
    const status = (await api('GET', `/orders/${o.id}`, c)).body.status;
    assert.equal(status, payable ? 'paid' : 'pending');
  }
  // rejected payments never reach the provider and leave no payment records
  assert.equal(cardGateway.charges.length, 3);
  assert.equal((await pool.query('SELECT 1 FROM payments')).rowCount, 3);
});

test('minimum payable amount applies to the order total, and a small order can still be cancelled', async () => {
  const a = await admin();
  const c = await customer();
  const cheap = await product(a, 10, 3000, 'Cheap');
  const small = await orderFor(c, cheap, 3); // 90 RUB
  assert.equal((await api('POST', `/orders/${small.id}/pay`, c, { method: 'card', card: CARD })).status, 409);
  const big = await orderFor(c, cheap, 4); // 120 RUB
  assert.equal((await api('POST', `/orders/${big.id}/pay`, c, { method: 'card', card: CARD })).status, 201);
  assert.equal((await api('POST', `/orders/${small.id}/cancel`, c, { reason: "changed my mind" })).status, 200);
  assert.equal(await stockOf(cheap), 6);
});

test('cancel: reason is required and is passed to refund and notification', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 15050);
  const o = await orderFor(c, pid, 1);
  await api('POST', `/orders/${o.id}/pay`, c, PAYPAL);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, c)).status, 400);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, c, { reason: '   ' })).status, 400);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, c, { reason: 5 })).status, 400);
  assert.equal((await api('GET', `/orders/${o.id}`, c)).body.status, 'paid'); // nothing happened
  assert.equal(paypalApi.refunds.length, 0);
  const r = await api('POST', `/orders/${o.id}/cancel`, a, { reason: 'Out of fashion' });
  assert.equal(r.status, 200);
  assert.equal(r.body.cancelReason, 'Out of fashion');
  assert.equal((await api('GET', `/orders/${o.id}`, c)).body.cancelReason, 'Out of fashion');
  const refund = (await pool.query('SELECT reason FROM refunds WHERE order_id=$1', [o.id])).rows[0];
  assert.equal(refund.reason, 'Out of fashion');
  assert.equal(paypalApi.refunds[0].noteToPayer, 'Out of fashion');
  assert.match(sentFor().at(-1)!.body, /Reason: Out of fashion/);
});

test('cancel (unpaid): reason is stored and sent in the notification', async () => {
  const a = await admin();
  const c = await customer();
  const o = await orderFor(c, await product(a), 1);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, c, { reason: 'Found cheaper' })).status, 200);
  assert.match(sentFor().at(-1)!.body, /Reason: Found cheaper/);
  assert.equal((await pool.query('SELECT 1 FROM refunds')).rowCount, 0);
});

test('assembly: only staff start it; once, and not for cancelled orders', async () => {
  const a = await admin();
  const m = await staff('manager');
  const s = await staff('support');
  const c = await customer();
  const pid = await product(a, 10, 15050);
  const o = await orderFor(c, pid, 1);
  assert.equal((await api('POST', `/orders/${o.id}/start-assembly`, c)).status, 403);
  assert.equal((await api('POST', `/orders/${o.id}/start-assembly`, s)).status, 403);
  assert.equal((await api('POST', `/orders/${o.id}/start-assembly`)).status, 401);
  assert.equal((await api('GET', `/orders/${o.id}`, c)).body.assemblyStartedAt, null);
  const r = await api('POST', `/orders/${o.id}/start-assembly`, m);
  assert.equal(r.status, 200);
  assert.ok(r.body.assemblyStartedAt);
  assert.ok((await api('GET', `/orders/${o.id}`, c)).body.assemblyStartedAt);
  assert.equal((await api('POST', `/orders/${o.id}/start-assembly`, a)).status, 409); // already started
  const o2 = await orderFor(c, pid, 1);
  await api('POST', `/orders/${o2.id}/cancel`, c, { reason: 'x' });
  assert.equal((await api('POST', `/orders/${o2.id}/start-assembly`, a)).status, 409); // cancelled
});

test('cancel rules: paid order cancellable only before assembly starts', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const pid = await product(a, 10, 15050);
  const before = await orderFor(c, pid, 1);
  await api('POST', `/orders/${before.id}/pay`, c, { method: 'card', card: CARD });
  assert.equal((await api('POST', `/orders/${before.id}/cancel`, c, { reason: 'early' })).status, 200);

  const o = await orderFor(c, pid, 2);
  await api('POST', `/orders/${o.id}/pay`, c, { method: 'card', card: CARD });
  assert.equal((await api('POST', `/orders/${o.id}/start-assembly`, m)).status, 200);
  for (const tok of [c, a]) {
    const r = await api('POST', `/orders/${o.id}/cancel`, tok, { reason: 'too late' });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'assembly_started');
  }
  assert.equal((await api('GET', `/orders/${o.id}`, c)).body.status, 'paid');
  assert.equal(await stockOf(pid), 8); // 10 - 1 + 1 (cancelled) - 2
  assert.equal((await pool.query('SELECT 1 FROM refunds')).rowCount, 1); // only the early cancel
  // it can still be delivered
  assert.equal((await api('POST', `/orders/${o.id}/deliver`, a)).status, 200);
});

test('cancel rules: unpaid order cannot be cancelled after assembly started, but can still be paid', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 15050);
  const o = await orderFor(c, pid, 1);
  assert.equal((await api('POST', `/orders/${o.id}/start-assembly`, a)).status, 200);
  const r = await api('POST', `/orders/${o.id}/cancel`, c, { reason: 'changed mind' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'assembly_started');
  assert.equal(await stockOf(pid), 9);
  assert.equal((await api('GET', `/orders/${o.id}`, c)).body.status, 'pending');
  assert.equal((await api('POST', `/orders/${o.id}/pay`, c, { method: 'card', card: CARD })).status, 201);
});

test('cancel and start-assembly race: exactly one wins and state is consistent', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 15050);
  const o = await orderFor(c, pid, 1);
  const [cancel, assembly] = await Promise.all([
    api('POST', `/orders/${o.id}/cancel`, c, { reason: 'race' }),
    api('POST', `/orders/${o.id}/start-assembly`, a)
  ]);
  assert.equal([cancel.status, assembly.status].filter((s) => s === 200).length, 1);
  const final = (await api('GET', `/orders/${o.id}`, c)).body;
  if (cancel.status === 200) { assert.equal(final.status, 'cancelled'); assert.equal(final.assemblyStartedAt, null); assert.equal(await stockOf(pid), 10); }
  else { assert.equal(final.status, 'pending'); assert.ok(final.assemblyStartedAt); assert.equal(await stockOf(pid), 9); }
});

async function orderWith(buyer: string, pid: string, qty: number, promoCode?: string) {
  await api('POST', '/cart/items', buyer, { productId: pid, quantity: qty });
  return api('POST', '/orders', buyer, { promoCode, address: ADDR });
}

test('discount: volume 10% only when subtotal is strictly above 5000 RUB', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 100, 250_000, 'Big'); // 2500 RUB
  const exactly = await orderWith(c, pid, 2); // 5000.00 - not above
  assert.equal(exactly.status, 201);
  assert.equal(exactly.body.subtotalCents, 500_000);
  assert.equal(exactly.body.discountCents, 0);
  assert.equal(exactly.body.totalCents, 500_000);
  const above = await orderWith(c, pid, 3); // 7500
  assert.equal(above.body.subtotalCents, 750_000);
  assert.equal(above.body.discountCents, 75_000);
  assert.equal(above.body.totalCents, 675_000);
  const cent = await product(a, 10, 500_001, 'Cent over');
  const over = await orderWith(c, cent, 1);
  assert.equal(over.body.discountCents, 50_000); // floor(5000.01 * 10%) = 500.00 (rounded down to kopecks)
});

test('discount: SALE20 gives 20% regardless of amount; code is case-insensitive', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 100, 20_000, 'Small'); // 200 RUB
  const r = await orderWith(c, pid, 1, ' sale20 ');
  assert.equal(r.status, 201);
  assert.equal(r.body.promoCode, 'SALE20');
  assert.equal(r.body.discountCents, 4_000);
  assert.equal(r.body.totalCents, 16_000);
  assert.equal((await api('GET', `/orders/${r.body.id}`, c)).body.totalCents, 16_000);
  const none = await orderWith(c, pid, 1);
  assert.equal(none.body.discountCents, 0);
  assert.equal(none.body.promoCode, null);
});

test('discount: discounts do not stack, the larger one applies (max 50%)', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 100, 300_000, 'Large'); // 3000 RUB
  const both = await orderWith(c, pid, 2, 'SALE20'); // 6000 RUB: volume 10% vs promo 20% -> 20%
  assert.equal(both.body.discountCents, 120_000);
  assert.equal(both.body.totalCents, 480_000);
  const volumeOnly = await orderWith(c, pid, 2);
  assert.equal(volumeOnly.body.discountCents, 60_000);
  const { priceOrder } = await import('../src/orders/domain/Pricing');
  for (const [sub, promo] of [[1, 'SALE20'], [999_999_999, 'SALE20'], [10, undefined], [600_000, undefined]] as const) {
    const p = priceOrder(sub, 'RUB', promo);
    assert.ok(p.discountCents <= Math.floor(sub / 2));
    assert.equal(p.totalCents, sub - p.discountCents);
  }
});

test('discount: threshold for USD/EUR is the 1:50 equivalent (100 units)', async () => {
  const a = await admin();
  const c = await customer();
  const usd = await product(a, 10, 10_000, 'U100', 'USD');
  assert.equal((await orderWith(c, usd, 1)).body.discountCents, 0);
  const eur = await product(a, 10, 10_001, 'E100', 'EUR');
  const r = await orderWith(c, eur, 1);
  assert.equal(r.body.discountCents, 1_000);
  assert.equal(r.body.totalCents, 9_001);
});

test('discount: unknown promo code is rejected without side effects', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 20_000);
  await api('POST', '/cart/items', c, { productId: pid, quantity: 2 });
  for (const code of ['NOPE', 123]) {
    const r = await api('POST', '/orders', c, { promoCode: code, address: ADDR });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'invalid_promo_code');
  }
  assert.equal(await stockOf(pid), 10);
  assert.equal((await api('GET', '/cart', c)).body.items.length, 1);
  assert.equal((await api('GET', '/orders', c)).body.length, 0);
});

test('discount: payment and refund use the discounted amount, in any method', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 100, 300_000, 'Large'); // 3000 RUB
  const o1 = (await orderWith(c, pid, 2, 'SALE20')).body; // 6000 -> 4800 RUB
  const paid = await api('POST', `/orders/${o1.id}/pay`, c, { method: 'card', card: CARD });
  assert.equal(paid.status, 201);
  assert.equal(paid.body.amountCents, 480_000);
  assert.deepEqual(cardGateway.charges, [{ amountCents: 480_000, currency: 'RUB' }]);
  assert.equal((await api('POST', `/orders/${o1.id}/cancel`, c, { reason: 'x' })).status, 200);
  assert.equal(Number((await pool.query('SELECT amount_cents FROM refunds WHERE order_id=$1', [o1.id])).rows[0].amount_cents), 480_000);
  assert.equal(cardGateway.refunds[0].amountCents, 480_000);
  assert.match(sentFor().at(-1)!.body, /4800\.00 RUB/);

  const o2 = (await orderWith(c, pid, 2)).body; // 6000 -> 5400 RUB via PayPal
  assert.equal((await api('POST', `/orders/${o2.id}/pay`, c, PAYPAL)).body.amountCents, 540_000);
  await api('POST', `/orders/${o2.id}/cancel`, c, { reason: 'y' });
  assert.equal(paypalApi.refunds[0].value, '5400.00');
});

test('discount: minimum payable amount is checked after the discount', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 11_000, 'Borderline'); // 110 RUB, 88 RUB after SALE20
  const discounted = (await orderWith(c, pid, 1, 'SALE20')).body;
  assert.equal(discounted.totalCents, 8_800);
  const r = await api('POST', `/orders/${discounted.id}/pay`, c, { method: 'card', card: CARD });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'amount_below_minimum');
  const plain = (await orderWith(c, pid, 1)).body; // 110 RUB, no discount -> payable
  assert.equal((await api('POST', `/orders/${plain.id}/pay`, c, { method: 'card', card: CARD })).status, 201);
});

const payPart = (token: string, orderId: string, body: Record<string, unknown>) =>
  api('POST', `/orders/${orderId}/pay`, token, body);
const orderOf = async (token: string, id: string) => (await api('GET', `/orders/${id}`, token)).body;

test('partial payments: order is paid only when successful payments cover the total, methods can differ', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 30_000, 'P'); // 300 RUB
  const o = await orderFor(c, pid, 1);
  const p1 = await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 10_000 });
  assert.equal(p1.status, 201);
  assert.equal(p1.body.amountCents, 10_000);
  assert.deepEqual(p1.body.order, { status: 'pending', totalCents: 30_000, paidCents: 10_000, remainingCents: 20_000 });
  assert.equal((await orderOf(c, o.id)).status, 'pending');
  assert.equal((await orderOf(c, o.id)).paidCents, 10_000);
  const p2 = await payPart(c, o.id, { ...PAYPAL, amountCents: 5_000 });
  assert.equal(p2.body.order.remainingCents, 15_000);
  assert.equal((await orderOf(c, o.id)).status, 'pending');
  // default amount = whole remaining balance
  const p3 = await payPart(c, o.id, { method: 'card', card: CARD });
  assert.equal(p3.status, 201);
  assert.equal(p3.body.amountCents, 15_000);
  assert.equal(p3.body.order.status, 'paid');
  assert.equal(p3.body.order.remainingCents, 0);
  assert.equal((await orderOf(c, o.id)).status, 'paid');
  assert.deepEqual(cardGateway.charges.map((x) => x.amountCents), [10_000, 15_000]);
  const list = await api('GET', `/orders/${o.id}/payments`, c);
  assert.deepEqual(list.body.map((p: any) => `${p.method}:${p.amountCents}:${p.status}`), ['card:10000:succeeded', 'paypal:5000:succeeded', 'card:15000:succeeded']);
  // fully paid: nothing more can be paid
  assert.equal((await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 100 })).status, 409);
});

test('partial payments: overpayment and invalid amounts are rejected before charging', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const o = await orderFor(c, pid, 1);
  await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 20_000 });
  cardGateway.charges.length = 0;
  for (const amountCents of [10_001, 1_000_000, 0, -5, 10.5, '100']) {
    const r = await payPart(c, o.id, { method: 'card', card: CARD, amountCents });
    assert.equal(r.status, 400, String(amountCents));
  }
  assert.equal((await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 10_001 })).body.error.code, 'overpayment');
  assert.equal(cardGateway.charges.length, 0);
  assert.equal((await orderOf(c, o.id)).paidCents, 20_000);
  const exact = await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 10_000 });
  assert.equal(exact.body.order.status, 'paid');
});

test('partial payments: a declined part leaves the order and earlier payments untouched', async () => {
  const a = await admin();
  const c = await customer();
  const o = await orderFor(c, await product(a, 10, 30_000), 1);
  await payPart(c, o.id, { ...PAYPAL, amountCents: 10_000 });
  const bad = await payPart(c, o.id, { method: 'card', card: { ...CARD, number: '4000000000000002' }, amountCents: 5_000 });
  assert.equal(bad.status, 402);
  const after = await orderOf(c, o.id);
  assert.equal(after.paidCents, 10_000);
  assert.equal(after.status, 'pending');
  assert.equal((await payPart(c, o.id, { method: 'card', card: CARD })).body.order.status, 'paid');
});

test('partial payments: concurrent payments never overpay; the surplus charge is refunded', async () => {
  const a = await admin();
  const c = await customer();
  const o = await orderFor(c, await product(a, 10, 30_000), 1);
  const rs = await Promise.all([1, 2, 3].map(() => payPart(c, o.id, { method: 'card', card: CARD, amountCents: 20_000 })));
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
  const order = await orderOf(c, o.id);
  assert.equal(order.paidCents, 20_000);
  assert.equal(order.status, 'pending');
  const ok = await pool.query("SELECT count(*)::int AS n FROM payments WHERE order_id=$1 AND status='succeeded'", [o.id]);
  assert.equal(ok.rows[0].n, 1);
  assert.equal(cardGateway.refunds.length, cardGateway.charges.length - 1); // every extra charge was given back
});

test('cancel: all successful payments are refunded, each via its own provider; stock returned', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const o = await orderFor(c, pid, 2); // 600 RUB
  await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 20_000 });
  await payPart(c, o.id, { ...PAYPAL, amountCents: 25_000 });
  await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 15_000 });
  assert.equal((await orderOf(c, o.id)).status, 'paid');
  assert.equal(await stockOf(pid), 8);
  const r = await api('POST', `/orders/${o.id}/cancel`, c, { reason: 'refund all' });
  assert.equal(r.status, 200);
  const refunds = (await pool.query('SELECT method, amount_cents, reason FROM refunds WHERE order_id=$1 ORDER BY amount_cents', [o.id])).rows;
  assert.deepEqual(refunds.map((x) => `${x.method}:${x.amount_cents}`), ['card:15000', 'card:20000', 'paypal:25000']);
  assert.ok(refunds.every((x) => x.reason === 'refund all'));
  assert.deepEqual(cardGateway.refunds.map((x) => x.amountCents).sort(), [15_000, 20_000]);
  assert.equal(paypalApi.refunds.length, 1);
  assert.equal(paypalApi.refunds[0].value, '250.00');
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM payments WHERE order_id=$1 AND status='refunded'", [o.id])).rows[0].n, 3);
  assert.equal(await stockOf(pid), 10);
  assert.match(sentFor().at(-1)!.body, /600\.00 RUB.*card, paypal/);
  assert.equal((await payPart(c, o.id, { method: 'card', card: CARD })).status, 409); // cancelled: no more payments
});

test('cancel: partially paid (still pending) order is refunded for what was paid', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const o = await orderFor(c, pid, 1);
  await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 12_000 });
  await payPart(c, o.id, { ...PAYPAL, amountCents: 3_000 });
  assert.equal((await orderOf(c, o.id)).status, 'pending');
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, c, { reason: 'changed mind' })).status, 200);
  assert.equal(Number((await pool.query('SELECT sum(amount_cents) AS s FROM refunds WHERE order_id=$1', [o.id])).rows[0].s), 15_000);
  assert.equal(await stockOf(pid), 10);
  assert.match(sentFor().at(-1)!.body, /150\.00 RUB/);
});

test('cancel: support cannot cancel a partially paid order of their own either', async () => {
  const a = await admin();
  const s = await staff('support');
  const o = await orderFor(s, await product(a, 5, 30_000), 1);
  await payPart(s, o.id, { ...PAYPAL, amountCents: 10_000 });
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, s, { reason: 'x' })).status, 403);
  assert.equal((await pool.query('SELECT 1 FROM refunds')).rowCount, 0);
});

test('cancel: a failing provider refund keeps the order and the unrefunded money; retry completes it', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const o = await orderFor(c, pid, 1);
  await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 10_000 });
  await payPart(c, o.id, { ...PAYPAL, amountCents: 20_000 });
  assert.equal((await orderOf(c, o.id)).status, 'paid');
  const original = paypalApi.refundCapture.bind(paypalApi);
  paypalApi.refundCapture = async () => { throw new Error('paypal down'); };
  try {
    const r = await api('POST', `/orders/${o.id}/cancel`, c, { reason: 'try' });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'refund_failed');
  } finally { paypalApi.refundCapture = original; }
  const mid = await orderOf(c, o.id);
  assert.equal(mid.status, 'paid'); // card part (100 RUB) was returned, PayPal part (200 RUB) is still held
  assert.equal(mid.paidCents, 20_000);
  assert.equal(await stockOf(pid), 9); // stock not released yet
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, c, { reason: 'retry' })).status, 200);
  assert.equal(await stockOf(pid), 10);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM refunds WHERE order_id=$1', [o.id])).rows[0].n, 2);
  assert.equal(cardGateway.refunds.length, 1); // card payment refunded exactly once
});

test('partial payments: discounted total is what has to be covered; minimum rule uses the order total', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 100, 300_000, 'Large');
  const o = (await orderWith(c, pid, 2, 'SALE20')).body; // 4800 RUB
  assert.equal((await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 480_001 })).body.error.code, 'overpayment');
  await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 1_000 }); // small part (10 RUB) is fine
  const done = await payPart(c, o.id, { ...PAYPAL });
  assert.equal(done.body.amountCents, 479_000);
  assert.equal(done.body.order.status, 'paid');
  const tiny = await product(a, 5, 9_000, 'Tiny'); // 90 RUB order: never payable, even partially
  const t = await orderFor(c, tiny, 1);
  assert.equal((await payPart(c, t.id, { method: 'card', card: CARD, amountCents: 5_000 })).body.error.code, 'amount_below_minimum');
});

test('partial payments: delivery requires the order to be fully paid', async () => {
  const a = await admin();
  const c = await customer();
  const o = await orderFor(c, await product(a, 5, 30_000), 1);
  await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 10_000 });
  assert.equal((await api('POST', `/orders/${o.id}/deliver`, a)).status, 409); // only partially paid
  await payPart(c, o.id, { method: 'card', card: CARD });
  assert.equal((await api('POST', `/orders/${o.id}/deliver`, a)).status, 200);
});

const SPB = { region: 'spb', city: 'Saint Petersburg', street: 'Nevsky 10' };
async function orderIn(buyer: string, pid: string, address = ADDR, qty = 1) {
  await api('POST', '/cart/items', buyer, { productId: pid, quantity: qty });
  const r = await api('POST', '/orders', buyer, { address });
  assert.equal(r.status, 201);
  return r.body;
}

test('regions: checkout requires a delivery address; the order region comes from it', async () => {
  const a = await admin();
  const c = await customer();
  const pid = await product(a, 10, 15_050);
  await api('POST', '/cart/items', c, { productId: pid, quantity: 1 });
  for (const body of [undefined, {}, { address: 'Moscow' }, { address: { city: 'x', street: 'y' } }, { address: { region: 'msk', street: 'y' } },
    { address: { region: '  ', city: 'x', street: 'y' } }, { address: { region: 'msk', city: 'x', street: '' } }]) {
    const r = await api('POST', '/orders', c, body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal(await stockOf(pid), 10);
  assert.equal((await api('GET', '/cart', c)).body.items.length, 1);
  const ok = await api('POST', '/orders', c, { address: { region: ' SPB ', city: 'Saint Petersburg', street: 'Nevsky 10', building: '2', postalCode: '190000', recipient: 'Ivan' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.region, 'spb');
  assert.equal(ok.body.deliveryAddress.city, 'Saint Petersburg');
  assert.equal(ok.body.deliveryAddress.recipient, 'Ivan');
  assert.equal((await orderOf(c, ok.body.id)).region, 'spb');
});

test('regions: staff accounts need a region; it is normalized and returned', async () => {
  const a = await admin();
  const noRegion = await api('POST', '/users', a, { email: 'm1@example.com', password: 'password123', role: 'manager' });
  assert.equal(noRegion.status, 400);
  assert.equal((await api('POST', '/users', a, { email: 'm1@example.com', password: 'password123', role: 'manager', region: '' })).status, 400);
  const ok = await api('POST', '/users', a, { email: 'm1@example.com', password: 'password123', role: 'manager', region: ' MSK ' });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.region, 'msk');
  const login = await api('POST', '/auth/login', undefined, { email: 'm1@example.com', password: 'password123' });
  assert.equal(login.body.user.region, 'msk');
  const cust = await api('POST', '/users', a, { email: 'c1@example.com', password: 'password123', role: 'customer' });
  assert.equal(cust.status, 201);
  assert.equal(cust.body.region, null);
});

test('regions: manager sees only orders of their region; customer only their own', async () => {
  const a = await admin();
  const mMsk = await staff('manager', 'msk');
  const mSpb = await staff('manager', 'spb');
  const c1 = await customer('c1@example.com');
  const c2 = await customer('c2@example.com');
  const pid = await product(a, 10, 15_050);
  const o1 = await orderIn(c1, pid, ADDR);
  const o2 = await orderIn(c2, pid, SPB);
  const o3 = await orderIn(c2, pid, ADDR);
  assert.deepEqual((await api('GET', '/orders', mMsk)).body.map((o: any) => o.id).sort(), [o1.id, o3.id].sort());
  assert.deepEqual((await api('GET', '/orders', mSpb)).body.map((o: any) => o.id), [o2.id]);
  assert.equal((await api('GET', `/orders/${o1.id}`, mMsk)).status, 200);
  assert.equal((await api('GET', `/orders/${o1.id}`, mSpb)).status, 404);
  assert.equal((await api('GET', `/orders/${o2.id}`, mMsk)).status, 404);
  assert.equal((await api('GET', '/orders', c1)).body.length, 1);
  assert.equal((await api('GET', `/orders/${o3.id}`, c1)).status, 404);
  // a manager's own order in a foreign region stays visible to its owner
  const own = await orderIn(mMsk, pid, SPB);
  assert.equal((await api('GET', `/orders/${own.id}`, mMsk)).status, 200);
  assert.equal((await api('GET', '/orders', mMsk)).body.length, 3);
  assert.equal((await api('GET', `/orders/${own.id}`, mSpb)).status, 200);
});

test('regions: administrator sees and cancels only orders of their region', async () => {
  const a = await admin(); // msk
  const aSpb = await staff('admin', 'spb');
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const msk = await orderIn(c, pid, ADDR);
  const spb = await orderIn(c, pid, SPB);
  assert.deepEqual((await api('GET', '/orders', a)).body.map((o: any) => o.id), [msk.id]);
  assert.deepEqual((await api('GET', '/orders', aSpb)).body.map((o: any) => o.id), [spb.id]);
  assert.equal((await api('POST', `/orders/${spb.id}/cancel`, a, { reason: 'x' })).status, 404);
  assert.equal((await api('POST', `/orders/${msk.id}/cancel`, aSpb, { reason: 'x' })).status, 404);
  assert.equal((await orderOf(c, spb.id)).status, 'pending');
  assert.equal(await stockOf(pid), 8);
  assert.equal((await api('POST', `/orders/${msk.id}/cancel`, a, { reason: 'ok' })).status, 200);
  assert.equal((await api('POST', `/orders/${spb.id}/cancel`, aSpb, { reason: 'ok' })).status, 200);
  assert.equal(await stockOf(pid), 10);
});

test('regions: paid order of the region is cancelled with refund by the regional admin only', async () => {
  const a = await admin();
  const aSpb = await staff('admin', 'spb');
  const c = await customer();
  const o = await orderIn(c, await product(a, 5, 30_000), SPB);
  await payPart(c, o.id, { method: 'card', card: CARD });
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, a, { reason: 'wrong region' })).status, 404);
  assert.equal((await pool.query('SELECT 1 FROM refunds')).rowCount, 0);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, aSpb, { reason: 'ok' })).status, 200);
  assert.equal((await pool.query('SELECT 1 FROM refunds')).rowCount, 1);
});

test('regions: assembly and delivery are limited to the staff region too', async () => {
  const a = await admin();
  const aSpb = await staff('admin', 'spb');
  const mSpb = await staff('manager', 'spb');
  const mMsk = await staff('manager', 'msk');
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const o = await orderIn(c, pid, ADDR);
  assert.equal((await api('POST', `/orders/${o.id}/start-assembly`, mSpb)).status, 404);
  assert.equal((await api('POST', `/orders/${o.id}/start-assembly`, aSpb)).status, 404);
  assert.equal((await orderOf(c, o.id)).assemblyStartedAt, null);
  assert.equal((await api('POST', `/orders/${o.id}/start-assembly`, mMsk)).status, 200);
  await payPart(c, o.id, { method: 'card', card: CARD });
  assert.equal((await api('POST', `/orders/${o.id}/deliver`, aSpb)).status, 404);
  assert.equal((await orderOf(c, o.id)).status, 'paid');
  assert.equal((await api('POST', `/orders/${o.id}/deliver`, a)).status, 200);
});

test('regions: support sees payments only of orders of their region', async () => {
  const a = await admin();
  const sMsk = await staff('support', 'msk');
  const sSpb = await staff('support', 'spb');
  const c1 = await customer('c1@example.com');
  const c2 = await customer('c2@example.com');
  const pid = await product(a, 10, 30_000);
  const oMsk = await orderIn(c1, pid, ADDR);
  const oSpb = await orderIn(c2, pid, SPB);
  await payPart(c1, oMsk.id, { method: 'card', card: CARD });
  await payPart(c2, oSpb.id, { ...PAYPAL });
  const mskList = await api('GET', '/payments', sMsk);
  assert.deepEqual(mskList.body.map((p: any) => p.orderId), [oMsk.id]);
  assert.equal(mskList.body[0].region, 'msk');
  assert.deepEqual((await api('GET', '/payments', sSpb)).body.map((p: any) => p.orderId), [oSpb.id]);
  assert.equal((await api('GET', `/orders/${oMsk.id}/payments`, sMsk)).body.length, 1);
  assert.equal((await api('GET', `/orders/${oMsk.id}/payments`, sSpb)).body.length, 0);
  assert.equal((await api('GET', `/orders/${oSpb.id}/payments`, sMsk)).body.length, 0);
  // customers still see only their own, admin sees all payments (unchanged), support still cannot refund
  assert.equal((await api('GET', '/payments', c1)).body.length, 1);
  assert.equal((await api('GET', '/payments', a)).body.length, 2);
  assert.equal((await api('POST', `/orders/${oMsk.id}/cancel`, sMsk, { reason: 'x' })).status, 404);
  assert.equal((await pool.query('SELECT 1 FROM refunds')).rowCount, 0);
});

test('regions: staff without a matching region see nothing of other regions even with the same role', async () => {
  const a = await admin();
  const mOther = await staff('manager', 'kzn');
  const c = await customer();
  const pid = await product(a, 10, 15_050);
  const o = await orderIn(c, pid, ADDR);
  assert.equal((await api('GET', '/orders', mOther)).body.length, 0);
  assert.equal((await api('GET', `/orders/${o.id}`, mOther)).status, 404);
  assert.equal((await api('POST', `/orders/${o.id}/start-assembly`, mOther)).status, 404);
});

const refundItems = (token: string | undefined, orderId: string, items: unknown, reason: unknown = 'defect') =>
  api('POST', `/orders/${orderId}/refund`, token, { items, reason });
const refundSum = async (orderId: string) =>
  Number((await pool.query('SELECT coalesce(sum(amount_cents),0) AS s FROM refunds WHERE order_id=$1', [orderId])).rows[0].s);

test('partial refund: money for the returned items, order stays, items go back to stock', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const p1 = await product(a, 10, 40_000, 'A'); // 400 RUB
  const p2 = await product(a, 10, 25_000, 'B'); // 250 RUB
  await api('POST', '/cart/items', c, { productId: p1, quantity: 2 });
  await api('POST', '/cart/items', c, { productId: p2, quantity: 1 });
  const o = (await api('POST', '/orders', c, { address: ADDR })).body; // 1050 RUB, no discount
  await payPart(c, o.id, { method: 'card', card: CARD });
  assert.equal(await stockOf(p1), 8);
  const r = await refundItems(m, o.id, [{ productId: p1, quantity: 1 }], 'one item was broken');
  assert.equal(r.status, 200);
  assert.equal(r.body.refundedCents, 40_000);
  assert.equal(r.body.currency, 'RUB');
  assert.deepEqual(r.body.items.map((i: any) => [i.name, i.quantity]), [['A', 1]]);
  assert.deepEqual(r.body.order, { status: 'paid', heldCents: 65_000, refundedCents: 40_000 });
  assert.equal(await stockOf(p1), 9);
  assert.equal(await stockOf(p2), 9); // untouched
  assert.equal(await refundSum(o.id), 40_000);
  assert.equal(cardGateway.refunds.at(-1)!.amountCents, 40_000);
  assert.equal(cardGateway.refunds.at(-1)!.reason, 'one item was broken');
  const view = await orderOf(c, o.id);
  assert.equal(view.status, 'paid');
  assert.equal(view.refundedCents, 40_000);
  assert.equal(view.items.find((i: any) => i.productId === p1).returnedQuantity, 1);
  assert.match(sentFor().at(-1)!.body, /400\.00 RUB.*A x1.*one item was broken/);
  // several refunds for one order, up to what was bought
  assert.equal((await refundItems(m, o.id, [{ productId: p1, quantity: 1 }, { productId: p2, quantity: 1 }])).body.refundedCents, 65_000);
  assert.equal(await stockOf(p1), 10);
  assert.equal(await stockOf(p2), 10);
  assert.equal(await refundSum(o.id), 105_000); // everything that was paid, not more
  assert.equal((await refundItems(m, o.id, [{ productId: p1, quantity: 1 }])).status, 409);
  assert.equal(cardGateway.refunds.length, 2);
});

test('partial refund: amount includes the order discount; refunding everything returns exactly what was paid', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const pid = await product(a, 10, 300_000, 'Big'); // 3000 RUB
  const o = (await orderWith(c, pid, 2, 'SALE20')).body; // 6000 -> 4800 RUB
  assert.equal(o.totalCents, 480_000);
  await payPart(c, o.id, { method: 'card', card: CARD });
  assert.equal((await refundItems(m, o.id, [{ productId: pid, quantity: 1 }])).body.refundedCents, 240_000);
  assert.equal((await refundItems(m, o.id, [{ productId: pid, quantity: 1 }])).body.refundedCents, 240_000);
  assert.equal(await refundSum(o.id), 480_000);
  assert.equal((await orderOf(c, o.id)).paidCents, 0);
});

test('partial refund: cents never drift with odd discounts (sum of refunds = amount paid)', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const pid = await product(a, 10, 10_001, 'Odd'); // 100.01 RUB x 3 = 300.03, SALE20 -> 240.03
  const o = (await orderWith(c, pid, 3, 'SALE20')).body;
  assert.equal(o.totalCents, 24_003);
  await payPart(c, o.id, { method: 'card', card: CARD });
  const parts: number[] = [];
  for (let i = 0; i < 3; i++) parts.push((await refundItems(m, o.id, [{ productId: pid, quantity: 1 }])).body.refundedCents);
  assert.ok(parts.every((p) => p >= 8_000 && p <= 8_002), String(parts));
  assert.equal(parts.reduce((x, y) => x + y, 0), 24_003);
  assert.equal(await refundSum(o.id), 24_003);
  // all three at once in another order gives the same total
  const o2 = (await orderWith(c, pid, 3, 'SALE20')).body;
  await payPart(c, o2.id, { method: 'card', card: CARD });
  assert.equal((await refundItems(m, o2.id, [{ productId: pid, quantity: 3 }])).body.refundedCents, 24_003);
});

test('partial refund: spread over several payments (chronologically) via the original providers', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const pid = await product(a, 10, 15_000, 'Item'); // 2 x 150 RUB = 300 RUB
  const o = await orderFor(c, pid, 2);
  await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 10_000 });
  await payPart(c, o.id, { ...PAYPAL, amountCents: 20_000 });
  assert.equal((await refundItems(m, o.id, [{ productId: pid, quantity: 1 }])).status, 200); // 150: card 100 + paypal 50
  assert.deepEqual(cardGateway.refunds.map((x) => x.amountCents), [10_000]);
  assert.deepEqual(paypalApi.refunds.map((x) => x.value), ['50.00']);
  let rows = (await pool.query('SELECT method, amount_cents FROM refunds WHERE order_id=$1 ORDER BY created_at, id', [o.id])).rows;
  assert.deepEqual(rows.map((x) => `${x.method}:${x.amount_cents}`), ['card:10000', 'paypal:5000']);
  const statuses = async () => (await pool.query('SELECT method, status, refunded_cents FROM payments WHERE order_id=$1 ORDER BY created_at', [o.id])).rows;
  assert.deepEqual((await statuses()).map((x) => `${x.method}:${x.status}:${x.refunded_cents}`), ['card:refunded:10000', 'paypal:succeeded:5000']);
  assert.equal((await refundItems(m, o.id, [{ productId: pid, quantity: 1 }])).status, 200); // the remaining 150 from PayPal
  assert.deepEqual(paypalApi.refunds.map((x) => x.value), ['50.00', '150.00']);
  assert.deepEqual((await statuses()).map((x) => x.status), ['refunded', 'refunded']);
  assert.equal(await refundSum(o.id), 30_000);
});

test('partial refund: who may do it, and for which orders', async () => {
  const a = await admin();
  const m = await staff('manager');
  const mSpb = await staff('manager', 'spb');
  const aSpb = await staff('admin', 'spb');
  const s = await staff('support');
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const o = await orderFor(c, pid, 2);
  const items = [{ productId: pid, quantity: 1 }];
  assert.equal((await refundItems(m, o.id, items)).status, 409); // not paid yet
  await payPart(c, o.id, { method: 'card', card: CARD });
  assert.equal((await refundItems(undefined, o.id, items)).status, 401);
  assert.equal((await refundItems(c, o.id, items)).status, 403);
  assert.equal((await refundItems(s, o.id, items)).status, 403);
  assert.equal((await refundItems(mSpb, o.id, items)).status, 404);
  assert.equal((await refundItems(aSpb, o.id, items)).status, 404);
  assert.equal((await refundItems(m, '00000000-0000-4000-8000-000000000000', items)).status, 404);
  assert.equal(await refundSum(o.id), 0);
  assert.equal((await refundItems(a, o.id, items)).status, 200);
  assert.equal((await refundItems(m, o.id, items)).status, 200);
});

test('partial refund: input validation', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const other = await product(a, 10, 30_000, 'Other');
  const o = await orderFor(c, pid, 2);
  await payPart(c, o.id, { method: 'card', card: CARD });
  for (const items of [undefined, [], 'x', [{ productId: pid }], [{ productId: pid, quantity: 0 }], [{ productId: pid, quantity: 1.5 }], [{ quantity: 1 }], [{ productId: other, quantity: 1 }]]) {
    assert.equal((await refundItems(m, o.id, items)).status, 400, JSON.stringify(items));
  }
  assert.equal((await refundItems(m, o.id, [{ productId: pid, quantity: 3 }])).status, 409);
  assert.equal((await refundItems(m, o.id, [{ productId: pid, quantity: 1 }, { productId: pid, quantity: 2 }])).status, 409); // merged: 3 > 2
  assert.equal((await refundItems(m, o.id, [{ productId: pid, quantity: 1 }], null)).status, 400);
  assert.equal((await refundItems(m, o.id, [{ productId: pid, quantity: 1 }], '  ')).status, 400);
  assert.equal(await refundSum(o.id), 0);
  assert.equal(await stockOf(pid), 8);
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, a, { reason: 'x' })).status, 200);
  assert.equal((await refundItems(m, o.id, [{ productId: pid, quantity: 1 }])).status, 409); // cancelled
});

test('partial refund: works for delivered orders; cancel afterwards returns only the rest', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const o = await orderFor(c, pid, 3);
  await payPart(c, o.id, { method: 'card', card: CARD });
  assert.equal((await api('POST', `/orders/${o.id}/deliver`, a)).status, 200);
  assert.equal((await refundItems(m, o.id, [{ productId: pid, quantity: 1 }])).status, 200);
  assert.equal((await orderOf(c, o.id)).status, 'delivered');
  assert.equal(await stockOf(pid), 8); // 10 - 3 + 1
  // a paid (not delivered) order: refund one unit, then cancel -> the remaining units and money come back once
  const o2 = await orderFor(c, pid, 3);
  await payPart(c, o2.id, { method: 'card', card: CARD });
  assert.equal(await stockOf(pid), 5);
  await refundItems(m, o2.id, [{ productId: pid, quantity: 1 }]);
  assert.equal(await stockOf(pid), 6);
  assert.equal((await api('POST', `/orders/${o2.id}/cancel`, c, { reason: 'rest' })).status, 200);
  assert.equal(await stockOf(pid), 8); // 6 + 2 remaining units, the returned one is not counted twice
  assert.equal(await refundSum(o2.id), 90_000); // 300 + 600 = everything paid
  assert.equal((await pool.query("SELECT status FROM payments WHERE order_id=$1", [o2.id])).rows[0].status, 'refunded');
  assert.equal((await refundItems(m, o2.id, [{ productId: pid, quantity: 1 }])).status, 409);
});

test('partial refund: all items returned, then cancel needs no provider call and no double stock', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const o = await orderFor(c, pid, 2);
  await payPart(c, o.id, { method: 'card', card: CARD });
  await refundItems(m, o.id, [{ productId: pid, quantity: 2 }]);
  assert.equal(await stockOf(pid), 10);
  const refundsBefore = cardGateway.refunds.length;
  assert.equal((await api('POST', `/orders/${o.id}/cancel`, c, { reason: 'nothing left' })).status, 200);
  assert.equal(cardGateway.refunds.length, refundsBefore);
  assert.equal(await stockOf(pid), 10);
  assert.equal(await refundSum(o.id), 60_000);
});

test('partial refund: concurrent refunds of the same units never pay twice', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const o = await orderFor(c, pid, 2);
  await payPart(c, o.id, { method: 'card', card: CARD });
  const rs = await Promise.all([1, 2, 3, 4].map(() => refundItems(m, o.id, [{ productId: pid, quantity: 2 }])));
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
  assert.equal(await refundSum(o.id), 60_000);
  assert.equal(await stockOf(pid), 10);
  // refund races with cancel: the money is returned exactly once
  const o2 = await orderFor(c, pid, 2);
  await payPart(c, o2.id, { method: 'card', card: CARD });
  await Promise.all([
    refundItems(m, o2.id, [{ productId: pid, quantity: 2 }]),
    api('POST', `/orders/${o2.id}/cancel`, c, { reason: 'race' })
  ]);
  assert.equal(await refundSum(o2.id), 60_000);
  assert.equal(await stockOf(pid), 10);
});

test('partial refund: provider failure rolls the claim back; retry refunds only what is missing', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const pid = await product(a, 10, 15_000);
  const o = await orderFor(c, pid, 2); // 300 RUB
  await payPart(c, o.id, { method: 'card', card: CARD, amountCents: 10_000 });
  await payPart(c, o.id, { ...PAYPAL, amountCents: 20_000 });
  const original = paypalApi.refundCapture.bind(paypalApi);
  paypalApi.refundCapture = async () => { throw new Error('paypal down'); };
  try {
    const r = await refundItems(m, o.id, [{ productId: pid, quantity: 1 }]);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'refund_failed');
  } finally { paypalApi.refundCapture = original; }
  const mid = await orderOf(c, o.id);
  assert.equal(mid.items[0].returnedQuantity, 0);
  assert.equal(mid.refundedCents, 10_000); // the card part did go back
  assert.equal(mid.paidCents, 20_000);
  assert.equal(await stockOf(pid), 8); // nothing returned to stock yet
  const retry = await refundItems(m, o.id, [{ productId: pid, quantity: 1 }]);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.refundedCents, 5_000); // only the missing 50 RUB
  assert.equal(await refundSum(o.id), 15_000);
  assert.equal(await stockOf(pid), 9);
  assert.equal((await orderOf(c, o.id)).items[0].returnedQuantity, 1);
});

test('partial refund: a customer sees returned items and refunded amount on their order', async () => {
  const a = await admin();
  const m = await staff('manager');
  const c = await customer();
  const pid = await product(a, 10, 30_000);
  const o = await orderFor(c, pid, 2);
  await payPart(c, o.id, { method: 'card', card: CARD });
  await refundItems(m, o.id, [{ productId: pid, quantity: 1 }]);
  const mine = (await api('GET', '/orders', c)).body[0];
  assert.equal(mine.refundedCents, 30_000);
  assert.equal(mine.items[0].returnedQuantity, 1);
  assert.equal((await api('GET', '/payments', c)).body[0].status, 'succeeded'); // payment only partially refunded
});
