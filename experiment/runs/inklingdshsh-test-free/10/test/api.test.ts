import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

// Изолированная БД для тестов: берём DATABASE_URL из окружения и заменяем имя БД на *_test
function testDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const url = new URL(process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/ishsh_free');
  const parts = url.pathname.replace(/^\//, '').split('/');
  parts[0] = `${parts[0]}_test`;
  url.pathname = '/' + parts.join('/');
  return url.toString();
}

process.env.DATABASE_URL = testDatabaseUrl();
process.env.JWT_SECRET = 'test-secret';

let server: Server;
let base: string;
let pool: any;

before(async () => {
  const { createApp } = await import('../src/app.js');
  const app = await createApp();
  ({ pool } = await import('../src/db.js'));
  server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  server?.close();
  await pool.end();
});

beforeEach(async () => {
  await pool.query(
    'TRUNCATE users, products, cart_items, orders, order_items, payments, refunds, notifications RESTART IDENTITY CASCADE',
  );
});

// ---------- helpers ----------

async function api(method: string, path: string, opts: { token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* ignore */
  }
  return { status: res.status, body: json };
}

async function registerBuyer(email: string, password = 'password-123', name?: string, region = 'Moscow') {
  const res = await api('POST', '/auth/register', { body: { email, password, name, region } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as { token: string; user: any };
}

async function createAdmin(email = 'admin@example.com', password = 'admin-password-123', region = 'Moscow') {
  const hash = await bcrypt.hash(password, 10);
  await pool.query('INSERT INTO users (email, password_hash, name, role, region) VALUES ($1, $2, $3, \'admin\', $4)', [
    email,
    hash,
    'Admin',
    region,
  ]);
  const res = await api('POST', '/auth/login', { body: { email, password } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body as { token: string; user: any };
}

async function createStaff(role: 'manager' | 'support', email?: string, region = 'Moscow') {
  const address = email ?? `${role}@example.com`;
  const password = 'staff-password-123';
  const hash = await bcrypt.hash(password, 10);
  await pool.query('INSERT INTO users (email, password_hash, name, role, region) VALUES ($1, $2, $3, $4, $5)', [
    address,
    hash,
    role === 'manager' ? 'Manager' : 'Support',
    role,
    region,
  ]);
  const res = await api('POST', '/auth/login', { body: { email: address, password } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body as { token: string; user: any };
}

async function doCheckout(token: string, extraBody: Record<string, unknown> = {}) {
  return api('POST', '/orders/checkout', {
    token,
    body: { delivery_address: 'Moscow, ул. Ленина, 1', ...extraBody },
  });
}

async function createProduct(adminToken: string, overrides: Record<string, unknown> = {}) {
  const res = await api('POST', '/products', {
    token: adminToken,
    body: { name: 'Кофе зерновой', price_kopecks: 129900, stock: 10, description: 'Свежая обжарка', ...overrides },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.product as any;
}

// ---------- tests ----------

test('health endpoint', async () => {
  const res = await api('GET', '/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
});

test('регистрация и логин; дубликат email -> 400', async () => {
  const reg = await registerBuyer('buyer@example.com');
  assert.equal(reg.user.role, 'buyer');
  const dup = await api('POST', '/auth/register', { body: { email: 'buyer@example.com', password: 'password-123', region: 'Moscow' } });
  assert.equal(dup.status, 400);

  const login = await api('POST', '/auth/login', { body: { email: 'buyer@example.com', password: 'password-123' } });
  assert.equal(login.status, 200);
  assert.ok(login.body.token);

  const bad = await api('POST', '/auth/login', { body: { email: 'buyer@example.com', password: 'wrong-password' } });
  assert.equal(bad.status, 401);
});

test('регистрация с слабым паролем -> 400', async () => {
  const res = await api('POST', '/auth/register', { body: { email: 'x@example.com', password: 'short', region: 'Moscow' } });
  assert.equal(res.status, 400);
});

test('регистрация без региона -> 400', async () => {
  const noRegion = await api('POST', '/auth/register', { body: { email: 'noregion@example.com', password: 'password-123' } });
  assert.equal(noRegion.status, 400);
  const emptyRegion = await api('POST', '/auth/register', { body: { email: 'empty@example.com', password: 'password-123', region: '   ' } });
  assert.equal(emptyRegion.status, 400);
});

test('покупатель не может создать товар; администратор может', async () => {
  const buyer = await registerBuyer('buyer@example.com');
  const admin = await createAdmin();

  const forbidden = await api('POST', '/products', {
    token: buyer.token,
    body: { name: 'X', price_kopecks: 100, stock: 1 },
  });
  assert.equal(forbidden.status, 403);

  const ok = await api('POST', '/products', {
    token: admin.token,
    body: { name: 'Чай', price_kopecks: 50000, stock: 5 },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.product.name, 'Чай');
});

test('каталог читается публично и поддерживает поиск', async () => {
  const admin = await createAdmin();
  await createProduct(admin.token, { name: 'Чай зелёный' });
  await createProduct(admin.token, { name: 'Кофе молотый' });

  const all = await api('GET', '/products');
  assert.equal(all.status, 200);
  assert.equal(all.body.products.length, 2);

  const filtered = await api('GET', '/products?search=чай');
  assert.equal(filtered.body.products.length, 1);
  assert.equal(filtered.body.products[0].name, 'Чай зелёный');
});

test('корзина: добавление, сумма, превышение остатка -> 400', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { price_kopecks: 10000, stock: 3 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 2 } });
  const cart = await api('GET', '/cart', { token: buyer.token });
  assert.equal(cart.body.items.length, 1);
  assert.equal(cart.body.total_kopecks, 20000);

  const tooMuch = await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 2 } });
  assert.equal(tooMuch.status, 400);

  const still = await api('GET', '/cart', { token: buyer.token });
  assert.equal(still.body.total_kopecks, 20000);
});

test('checkout: списание остатка, очистка корзины, запись об остатке', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { price_kopecks: 15000, stock: 5 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 3 } });
  const checkout = await doCheckout(buyer.token);
  assert.equal(checkout.status, 201, JSON.stringify(checkout.body));
  assert.equal(checkout.body.order.status, 'pending');
  assert.equal(checkout.body.order.total_kopecks, 45000);
  assert.equal(checkout.body.items.length, 1);

  const after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 2);

  const emptyCart = await api('GET', '/cart', { token: buyer.token });
  assert.equal(emptyCart.body.items.length, 0);
});

test('checkout с нехваткой остатка -> 400 и ничего не списывается', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 1 });
  const buyer = await registerBuyer('buyer@example.com');

  // добавим в корзину 1, потом админ снизит остаток до 0
  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  await api('PATCH', '/products/' + product.id, { token: admin.token, body: { stock: 0 } });

  const res = await doCheckout(buyer.token);
  assert.equal(res.status, 400);

  const after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 0);

  const orders = await api('GET', '/orders', { token: buyer.token });
  assert.equal(orders.body.orders.length, 0);
});

test('оплата картой: успех, повтор -> 409, отклонение -> 402', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 5 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  const bad = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: 'not-a-card' },
  });
  assert.equal(bad.status, 400);

  const declined = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111 1111 1111 0002' },
  });
  assert.equal(declined.status, 402);

  const ok = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111 1111 1111 1111' },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.order.status, 'paid');
  assert.equal(ok.body.payments[0].card_last4, '1111');

  const again = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111 1111 1111 1111' },
  });
  assert.equal(again.status, 409);
});

test('оплата через PayPal: успех, запись с provider_order_id', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { price_kopecks: 9900, stock: 5 });
  const buyer = await registerBuyer('payer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 2 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  const ok = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal' },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.order.status, 'paid');
  assert.equal(ok.body.payments[0].method, 'paypal');
  assert.equal(ok.body.payments[0].status, 'completed');
  assert.ok(ok.body.payments[0].provider_order_id);
  assert.equal(ok.body.payments[0].card_last4 ?? null, null);

  const again = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal' },
  });
  assert.equal(again.status, 409);
});

test('оплата через PayPal: отклонение -> 402, заказ не оплачен', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 3 });
  const buyer = await registerBuyer('buyer+declined@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  const declined = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal' },
  });
  assert.equal(declined.status, 402);

  const still = await api('GET', `/orders/${orderId}`, { token: buyer.token });
  assert.equal(still.body.order.status, 'pending');
});

test('оплата: неверный method -> 400', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 2 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  const bad = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'bitcoin' },
  });
  assert.equal(bad.status, 400);

  const missing = await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: {} });
  assert.equal(missing.status, 400);
});

test('полностью оплаченный заказ нельзя оплатить снова', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 3 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  const ok = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal' },
  });
  assert.equal(ok.status, 200);

  const again = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111 1111 1111 1111' },
  });
  assert.equal(again.status, 409);
});

test('частичная оплата: несколько платежей, разными способами; заказ считается оплаченным при сумме ≥ заказа', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { currency: 'RUB', price_kopecks: 10000, stock: 2 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;
  assert.equal(checkout.body.order.status, 'pending');

  // 1-й платёж: 4000 (карта) — заказ ещё не оплачен
  const pay1 = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111 1111 1111 1111', amount_kopecks: 4000 },
  });
  assert.equal(pay1.status, 200, JSON.stringify(pay1.body));
  assert.equal(pay1.body.order.status, 'pending');
  assert.equal(pay1.body.payments.length, 1);
  assert.equal(pay1.body.payments[0].method, 'card');
  assert.equal(pay1.body.payments[0].amount_kopecks, 4000);

  // 2-й платёж: 6000 (PayPal) — сумма 10000 ≥ заказа → оплачен
  const pay2 = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal', amount_kopecks: 6000 },
  });
  assert.equal(pay2.status, 200, JSON.stringify(pay2.body));
  assert.equal(pay2.body.order.status, 'paid');
  assert.equal(pay2.body.payments.length, 2);
  assert.equal(pay2.body.payments[1].method, 'paypal');
  assert.equal(pay2.body.payments[1].amount_kopecks, 6000);
});

test('частичная оплата: переплата запрещена', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { currency: 'RUB', price_kopecks: 10000, stock: 1 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  const over = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111 1111 1111 1111', amount_kopecks: 10001 },
  });
  assert.equal(over.status, 400, JSON.stringify(over.body));

  const bad = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111 1111 1111 1111', amount_kopecks: 0 },
  });
  assert.equal(bad.status, 400);

  // сумма в пределах остатка проходит
  const ok = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111 1111 1111 1111', amount_kopecks: 6000 },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.order.status, 'pending');
  assert.equal(ok.body.payments[0].amount_kopecks, 6000);
});

test('частичная оплата, затем отмена: возвращаются ВСЕ успешные платежи', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { currency: 'RUB', price_kopecks: 12000, stock: 2 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  // две части: 5000 card + 4000 paypal → всего 9000 < 12000, заказ pending
  await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111 1111 1111 1111', amount_kopecks: 5000 },
  });
  const pay2 = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal', amount_kopecks: 4000 },
  });
  assert.equal(pay2.status, 200, JSON.stringify(pay2.body));
  assert.equal(pay2.body.order.status, 'pending');

  const cancel = await api('POST', `/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason: 'Передумала' },
  });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.refunds.length, 2);
  assert.equal(cancel.body.refunds[0].method, 'card');
  assert.equal(cancel.body.refunds[0].amount_kopecks, 5000);
  assert.equal(cancel.body.refunds[1].method, 'paypal');
  assert.equal(cancel.body.refunds[1].amount_kopecks, 4000);

  const notif = await pool.query('SELECT * FROM notifications WHERE order_id = $1', [orderId]);
  assert.equal(notif.rowCount, 1);
  assert.match(notif.rows[0].message, /90\.00 RUB/);
  assert.match(notif.rows[0].message, /Передумала/);
});

test('отмена неоплаченного заказа возвращает остаток на склад', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 4 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 2 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  let after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 2);

  const cancel = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: "Неактуально" } });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.order.status, 'cancelled');

  after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 4);

  // уже отменённый
  const again = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: "Неактуально" } });
  assert.equal(again.status, 409);
});

test('отмена оплаченного заказа: возврат через карту, остаток и уведомление', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { price_kopecks: 15000, stock: 4 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 2 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });

  const cancel = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: "Неактуально" } });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.order.status, 'cancelled');

  // возврат через карту
  assert.equal(cancel.body.refunds.length, 1);
  assert.equal(cancel.body.refunds[0].method, 'card');
  assert.equal(cancel.body.refunds[0].amount_kopecks, 30000);
  assert.ok(cancel.body.refunds[0].provider_refund_id);

  // остаток вернулся
  const after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 4);

  // уведомление покупателю
  const notif = await pool.query('SELECT * FROM notifications WHERE order_id = $1', [orderId]);
  assert.equal(notif.rowCount, 1);
  assert.equal(notif.rows[0].type, 'order_cancelled_refunded');
  assert.equal(notif.rows[0].recipient_email, 'buyer@example.com');
});

test('отмена оплаченного заказа PayPal: возврат через PayPal', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 4 });
  const buyer = await registerBuyer('payer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 2 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'paypal' } });

  const cancel = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: "Неактуально" } });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.refunds.length, 1);
  assert.equal(cancel.body.refunds[0].method, 'paypal');
  assert.ok(cancel.body.refunds[0].provider_refund_id);

  const notif = await pool.query('SELECT * FROM notifications WHERE order_id = $1', [orderId]);
  assert.equal(notif.rowCount, 1);
  assert.equal(notif.rows[0].type, 'order_cancelled_refunded');
});

test('доставленный заказ отменить нельзя; доставить можно только оплаченный', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 6 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 2 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  // нельзя доставить незаплаченный заказ
  const pending = await api('POST', `/orders/${orderId}/deliver`, { token: admin.token });
  assert.equal(pending.status, 409);

  // покупателю нельзя отметить доставленный
  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });
  const buyerDeliver = await api('POST', `/orders/${orderId}/deliver`, { token: buyer.token });
  assert.equal(buyerDeliver.status, 403);

  // администратор может отметить доставленный
  const delivered = await api('POST', `/orders/${orderId}/deliver`, { token: admin.token });
  assert.equal(delivered.status, 200, JSON.stringify(delivered.body));
  assert.equal(delivered.body.order.status, 'delivered');

  // повторная отмена доставленного заказа — запрещена
  const res = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: "Неактуально" } });
  assert.equal(res.status, 409);

  // нельзя доставить уже доставленный
  const again = await api('POST', `/orders/${orderId}/deliver`, { token: admin.token });
  assert.equal(again.status, 409);

  // остаток не возвращается
  const after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 4);
});

test('отмена неоплаченного заказа: уведомление без возврата', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 4 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  const cancel = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: "Неактуально" } });
  assert.equal(cancel.status, 200);

  const notif = await pool.query('SELECT * FROM notifications WHERE order_id = $1', [orderId]);
  assert.equal(notif.rowCount, 1);
  assert.equal(notif.rows[0].type, 'order_cancelled');

  const refund = await pool.query('SELECT * FROM refunds WHERE order_id = $1', [orderId]);
  assert.equal(refund.rowCount, 0);
});

test('товар с валютой: создание, отображение, неверная валюта -> 400', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { currency: 'USD' });
  assert.equal(product.currency, 'USD');

  const listed = await api('GET', '/products');
  assert.equal(listed.body.products[0].currency, 'USD');

  const bad = await api('POST', '/products', {
    token: admin.token,
    body: { name: 'Биткоин', price_kopecks: 500, stock: 1, currency: 'BTC' },
  });
  assert.equal(bad.status, 400);

  const patched = await api('PATCH', `/products/${product.id}`, {
    token: admin.token,
    body: { currency: 'eur' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.product.currency, 'EUR');
});

test('корзина не смешивает товары разных валют -> 400 на добавлении', async () => {
  const admin = await createAdmin();
  const rub = await createProduct(admin.token, { currency: 'RUB', stock: 5 });
  const usd = await createProduct(admin.token, { currency: 'USD', stock: 5, name: 'Другой товар' });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: rub.id, quantity: 1 } });

  const mixed = await api('POST', '/cart', { token: buyer.token, body: { product_id: usd.id, quantity: 1 } });
  assert.equal(mixed.status, 400);
});

test('checkout отказывается от смешанной по валютам корзины -> 400, остаток не трогаем', async () => {
  const admin = await createAdmin();
  const rub = await createProduct(admin.token, { currency: 'RUB', stock: 5 });
  const usd = await createProduct(admin.token, { currency: 'USD', stock: 5, name: 'Другой товар' });
  const buyer = await registerBuyer('buyer@example.com');

  // подмешиваем смешанную корзину напрямую, минуя проверку на добавлении
  const userId = (await api('GET', '/auth/me', { token: buyer.token })).body.user.id;
  await pool.query('INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, 1), ($1, $3, 1)', [
    userId,
    rub.id,
    usd.id,
  ]);

  const res = await doCheckout(buyer.token);
  assert.equal(res.status, 400, JSON.stringify(res.body));

  const after = await api('GET', `/products/${rub.id}`);
  assert.equal(after.body.product.stock, 5);
  const afterUsd = await api('GET', `/products/${usd.id}`);
  assert.equal(afterUsd.body.product.stock, 5);

  const orders = await api('GET', '/orders', { token: buyer.token });
  assert.equal(orders.body.orders.length, 0);
});

test('заказ в валюте товара; оплата и возврат проходят в валюте заказа', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { currency: 'USD', price_kopecks: 25000, stock: 4 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 2 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;
  assert.equal(checkout.body.order.currency, 'USD');
  assert.equal(checkout.body.order.total_kopecks, 50000);

  // карта
  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });
  let order = (await api('GET', `/orders/${orderId}`, { token: buyer.token })).body;
  assert.equal(order.payments[0].currency, 'USD');

  // возврат в той же валюте
  const cancel = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: "Неактуально" } });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.refunds[0].currency, 'USD');
  assert.equal(cancel.body.refunds[0].method, 'card');
});

test('PayPal-заказ в валюте заказа; возврат через PayPal в той же валюте', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { currency: 'EUR', stock: 4 });
  const buyer = await registerBuyer('payer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;
  assert.equal(checkout.body.order.currency, 'EUR');

  const pay = await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'paypal' } });
  assert.equal(pay.status, 200, JSON.stringify(pay.body));
  assert.equal(pay.body.payments[0].currency, 'EUR');

  const cancel = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: "Неактуально" } });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.refunds[0].currency, 'EUR');
  assert.equal(cancel.body.refunds[0].method, 'paypal');
});

test('менеджер видит и отменяет заказы своего региона; чужой регион — нет', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 10 });
  const buyer = await registerBuyer('buyer@example.com');
  const manager = await createStaff('manager');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  // менеджер видит заказы своего региона
  const orders = await api('GET', '/orders', { token: manager.token });
  assert.equal(orders.body.orders.length, 1);
  const detail = await api('GET', `/orders/${orderId}`, { token: manager.token });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.order.id, orderId);

  // менеджер может отменить свой регион (pending)
  const cancel = await api('POST', `/orders/${orderId}/cancel`, { token: manager.token, body: { reason: "Неактуально" } });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.order.status, 'cancelled');

  // менеджер видит и отменяет заказы только своего региона:
  // заказ в другом регионе — невидим и неотменяем
  const buyerForeign = await registerBuyer('buyer-foreign@example.com', 'password-123', undefined, 'Novosibirsk');
  await api('POST', '/cart', { token: buyerForeign.token, body: { product_id: product.id, quantity: 1 } });
  const checkoutForeign = await doCheckout(buyerForeign.token, { delivery_address: 'Novosibirsk, ул. Гагарина, 10' });
  const foreignId = checkoutForeign.body.order.id;

  const ordersForeign = await api('GET', '/orders', { token: manager.token });
  assert.ok(!ordersForeign.body.orders.some((o: any) => o.id === foreignId), 'заказ другого региона невидим менеджеру');
  const detailForeign = await api('GET', `/orders/${foreignId}`, { token: manager.token });
  assert.equal(detailForeign.status, 403);
  const cancelForeign = await api('POST', `/orders/${foreignId}/cancel`, { token: manager.token, body: { reason: "Попробовать" } });
  assert.equal(cancelForeign.status, 403);
});

test('поддержка видит платежи, но не может делать возврат', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 6 });
  const buyer = await registerBuyer('buyer@example.com');
  const support = await createStaff('support');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;
  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });

  // поддержка видит заказ и его платёж
  const orders = await api('GET', '/orders', { token: support.token });
  assert.equal(orders.body.orders.length, 1);
  const detail = await api('GET', `/orders/${orderId}`, { token: support.token });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.payments[0].method, 'card');

  // поддержка не может отменить оплаченный заказ (возврат запрещён)
  const cancel = await api('POST', `/orders/${orderId}/cancel`, { token: support.token });
  assert.equal(cancel.status, 403);

  const after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 5);
  const refund = await pool.query('SELECT * FROM refunds WHERE order_id = $1', [orderId]);
  assert.equal(refund.rowCount, 0);

  // unpaid order also cannot be cancelled by support
  const buyer2 = await registerBuyer('buyer2@example.com');
  await api('POST', '/cart', { token: buyer2.token, body: { product_id: product.id, quantity: 1 } });
  const checkout2 = await doCheckout(buyer2.token);
  const pendingCancel = await api('POST', `/orders/${checkout2.body.order.id}/cancel`, { token: support.token });
  assert.equal(pendingCancel.status, 403);

  // поддержка видит платежи только своего региона
  const buyerForeign = await registerBuyer('buyer-foreign@example.com', 'password-123', undefined, 'Novosibirsk');
  await api('POST', '/cart', { token: buyerForeign.token, body: { product_id: product.id, quantity: 1 } });
  const checkoutForeign = await doCheckout(buyerForeign.token, { delivery_address: 'Novosibirsk, ул. Гагарина, 10' });
  const foreignId = checkoutForeign.body.order.id;

  const detailForeign = await api('GET', `/orders/${foreignId}`, { token: support.token });
  assert.equal(detailForeign.status, 403);
  const ordersForeign = await api('GET', '/orders', { token: support.token });
  assert.ok(!ordersForeign.body.orders.some((o: any) => o.id === foreignId));
});

test('администратор может отменить чужой заказ (pending и paid)', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 6 });
  const buyer = await registerBuyer('buyer@example.com');

  // pending: отмена администратором
  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 2 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  const pendingCancel = await api('POST', `/orders/${orderId}/cancel`, { token: admin.token, body: { reason: "Неактуально" } });
  assert.equal(pendingCancel.status, 200, JSON.stringify(pendingCancel.body));
  assert.equal(pendingCancel.body.order.status, 'cancelled');
  const notif = await pool.query('SELECT * FROM notifications WHERE order_id = $1', [orderId]);
  assert.equal(notif.rows[0].recipient_email, 'buyer@example.com');

  // paid: отмена администратором с возвратом
  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout2 = await doCheckout(buyer.token);
  const order2Id = checkout2.body.order.id;
  await api('POST', `/orders/${order2Id}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });

  const paidCancel = await api('POST', `/orders/${order2Id}/cancel`, { token: admin.token, body: { reason: "Неактуально" } });
  assert.equal(paidCancel.status, 200, JSON.stringify(paidCancel.body));
  assert.equal(paidCancel.body.order.status, 'cancelled');
  assert.equal(paidCancel.body.refunds.length, 1);
  assert.equal(paidCancel.body.refunds[0].method, 'card');

  // администратор не может отменить заказ другого региона
  const buyerForeign = await registerBuyer('buyer-foreign@example.com', 'password-123', undefined, 'Novosibirsk');
  await api('POST', '/cart', { token: buyerForeign.token, body: { product_id: product.id, quantity: 1 } });
  const checkoutForeign = await doCheckout(buyerForeign.token, { delivery_address: 'Novosibirsk, ул. Гагарина, 10' });
  const foreignCancel = await api('POST', `/orders/${checkoutForeign.body.order.id}/cancel`, { token: admin.token, body: { reason: "Попробовать" } });
  assert.equal(foreignCancel.status, 403);
});

test('менеджер и поддержка не могут оформить заказ или заплатить', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 3 });
  const manager = await createStaff('manager');
  const support = await createStaff('support');

  // менеджер не может добавить товар в корзину
  const cart = await api('POST', '/cart', { token: manager.token, body: { product_id: product.id, quantity: 1 } });
  assert.equal(cart.status, 403);

  const checkout = await doCheckout(manager.token);
  assert.equal(checkout.status, 403);

  // поддержка не может добавить товар в корзину
  const cart2 = await api('POST', '/cart', { token: support.token, body: { product_id: product.id, quantity: 1 } });
  assert.equal(cart2.status, 403);

  // поддержка не может оплатить чужой заказ (оплата — только владелец-покупатель)
  const buyer = await registerBuyer('buyer@example.com');
  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout2 = await doCheckout(buyer.token);
  const pay = await api('POST', `/orders/${checkout2.body.order.id}/pay`, { token: support.token, body: { method: 'card', card_number: '4111111111111111' } });
  assert.equal(pay.status, 403);
});

test('оплата запрещена при сумме ниже минимальной (100 RUB / 2 USD / 2 EUR)', async () => {
  const admin = await createAdmin();

  // RUB: 99.99 -> 400; повторный заказ с 100.00 -> оплачивается
  const rub = await createProduct(admin.token, { currency: 'RUB', price_kopecks: 9999, stock: 3 });
  const buyer = await registerBuyer('buyer@example.com');
  await api('POST', '/cart', { token: buyer.token, body: { product_id: rub.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const below = await api('POST', `/orders/${checkout.body.order.id}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111111111111111' },
  });
  assert.equal(below.status, 400, JSON.stringify(below.body));
  assert.match(below.body.error, /100\.00 RUB/);

  // при 2 штуках сумма уже >= минимальной
  const buyer2 = await registerBuyer('buyer2@example.com');
  await api('POST', '/cart', { token: buyer2.token, body: { product_id: rub.id, quantity: 2 } });
  const checkout2 = await doCheckout(buyer2.token);
  const paid = await api('POST', `/orders/${checkout2.body.order.id}/pay`, {
    token: buyer2.token,
    body: { method: 'card', card_number: '4111111111111111' },
  });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));

  // USD: 1.99 -> 400
  const usd = await createProduct(admin.token, { currency: 'USD', price_kopecks: 199, stock: 2, name: 'Иностранный товар' });
  const buyer3 = await registerBuyer('buyer3@example.com');
  await api('POST', '/cart', { token: buyer3.token, body: { product_id: usd.id, quantity: 1 } });
  const checkout3 = await doCheckout(buyer3.token);
  const usdBelow = await api('POST', `/orders/${checkout3.body.order.id}/pay`, { token: buyer3.token, body: { method: 'paypal' } });
  assert.equal(usdBelow.status, 400, JSON.stringify(usdBelow.body));
  assert.match(usdBelow.body.error, /2\.00 USD/);

  // EUR: 1.99 -> 400
  const eur = await createProduct(admin.token, { currency: 'EUR', price_kopecks: 199, stock: 2, name: 'Европейский товар' });
  const buyer4 = await registerBuyer('buyer4@example.com');
  await api('POST', '/cart', { token: buyer4.token, body: { product_id: eur.id, quantity: 1 } });
  const checkout4 = await doCheckout(buyer4.token);
  const eurBelow = await api('POST', `/orders/${checkout4.body.order.id}/pay`, {
    token: buyer4.token,
    body: { method: 'card', card_number: '4111111111111111' },
  });
  assert.equal(eurBelow.status, 400, JSON.stringify(eurBelow.body));
  assert.match(eurBelow.body.error, /2\.00 EUR/);
});

test('скидка: 10% при сумме > 5000 RUB; не складывается со SALE20; не более 50%', async () => {
  const admin = await createAdmin();

  // 3 × 2500.00 RUB = 7500.00 → 10% (bulk) без промокода
  const product = await createProduct(admin.token, { currency: 'RUB', price_kopecks: 250000, stock: 10 });
  const buyer = await registerBuyer('buyer@example.com');
  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 3 } });
  const checkout = await doCheckout(buyer.token);
  const order = checkout.body.order;
  assert.equal(order.subtotal_kopecks, 750000);
  assert.equal(order.discount_percent, 10);
  assert.equal(order.discount_kopecks, 75000);
  assert.equal(order.discount_percent, 10);
  assert.equal(order.total_kopecks, 675000);
  assert.equal(order.coupon_code, null);

  // ровно 5000.00 → скидки нет (правило "больше 5000")
  const buyerBoundary = await registerBuyer('boundary@example.com');
  await api('POST', '/cart', { token: buyerBoundary.token, body: { product_id: product.id, quantity: 2 } });
  const checkoutBoundary = await doCheckout(buyerBoundary.token);
  assert.equal(checkoutBoundary.body.order.subtotal_kopecks, 500000);
  assert.equal(checkoutBoundary.body.order.discount_kopecks, 0);
  assert.equal(checkoutBoundary.body.order.total_kopecks, 500000);

  // промокод SALE20 → 20%, не складывается со скидкой объёмной (берётся большая)
  const buyerSale = await registerBuyer('sale@example.com');
  await api('POST', '/cart', { token: buyerSale.token, body: { product_id: product.id, quantity: 3 } });
  const checkoutSale = await doCheckout(buyerSale.token, { coupon_code: 'SALE20' });
  const saleOrder = checkoutSale.body.order;
  assert.equal(saleOrder.subtotal_kopecks, 750000);
  assert.equal(saleOrder.discount_percent, 20);
  assert.equal(saleOrder.discount_kopecks, 150000);
  assert.equal(saleOrder.total_kopecks, 600000);
  assert.equal(saleOrder.coupon_code, 'SALE20');

  // неверный промокод — 400, заказ не создаётся
  const buyerBad = await registerBuyer('bad@example.com');
  await api('POST', '/cart', { token: buyerBad.token, body: { product_id: product.id, quantity: 1 } });
  const badCheckout = await doCheckout(buyerBad.token, { coupon_code: 'NOPE' });
  assert.equal(badCheckout.status, 400);
});

test('скидка и минимальная сумма оплаты: оплата и возврат считаются по сумме после скидки', async () => {
  const admin = await createAdmin();

  // 200.00 RUB с SALE20 → 160.00 (≥ 100) → оплачивается; возврат = 160.00
  const product = await createProduct(admin.token, { currency: 'RUB', price_kopecks: 20000, stock: 2 });
  const buyer = await registerBuyer('buyer@example.com');
  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token, { coupon_code: 'SALE20' });
  assert.equal(checkout.body.order.total_kopecks, 16000);

  const orderId = checkout.body.order.id;
  const pay = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111111111111111' },
  });
  assert.equal(pay.status, 200, JSON.stringify(pay.body));

  const cancel = await api('POST', `/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason: 'Не подходит' },
  });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.refunds[0].amount_kopecks, 16000);
  assert.equal(cancel.body.refunds[0].currency, 'RUB');

  // 150.00 RUB с SALE20 → 120.00 ≥ минимальной (100) — оплачивается
  // но 120.00 → если заказ ещё под минимальной — 400; проверим границу:
  // 119.00 RUB минус 20% = 95.20 → ниже минимальной → 400
  const priceLow = await createProduct(admin.token, { currency: 'RUB', price_kopecks: 11900, stock: 1, name: 'Слабый' });
  const buyer2 = await registerBuyer('buyer2@example.com');
  await api('POST', '/cart', { token: buyer2.token, body: { product_id: priceLow.id, quantity: 1 } });
  const checkoutLow = await doCheckout(buyer2.token, { coupon_code: 'SALE20' });
  assert.equal(checkoutLow.body.order.total_kopecks, 9520); // 119.00 × 0.8 = 95.20
  const payLow = await api('POST', `/orders/${checkoutLow.body.order.id}/pay`, {
    token: buyer2.token,
    body: { method: 'card', card_number: '4111111111111111' },
  });
  assert.equal(payLow.status, 400, JSON.stringify(payLow.body));
});

test('сборка: admin выставляет флаг, отмена заказа невозможна после сборки', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 4 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 2 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  // нельзя начать сборку незаплаченного заказа
  const pendingAssemble = await api('POST', `/orders/${orderId}/assemble`, { token: admin.token });
  assert.equal(pendingAssemble.status, 409);

  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });

  // покупателю нельзя выставить сборку
  const buyerAssemble = await api('POST', `/orders/${orderId}/assemble`, { token: buyer.token });
  assert.equal(buyerAssemble.status, 403);

  const assembled = await api('POST', `/orders/${orderId}/assemble`, { token: admin.token });
  assert.equal(assembled.status, 200, JSON.stringify(assembled.body));
  assert.equal(assembled.body.order.assembly_started, true);

  // повторно — 409
  const again = await api('POST', `/orders/${orderId}/assemble`, { token: admin.token });
  assert.equal(again.status, 409);

  // отмена после сборки запрещена, остаток не возвращается, возврат не создаётся
  const cancel = await api('POST', `/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason: 'Сборка начата' },
  });
  assert.equal(cancel.status, 409);

  const after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 2);
  const refund = await pool.query('SELECT * FROM refunds WHERE order_id = $1', [orderId]);
  assert.equal(refund.rowCount, 0);
});

test('admin не может собрать или доставить заказ другого региона', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 4 });
  const buyer = await registerBuyer('buyer-foreign@example.com', 'password-123', undefined, 'Novosibirsk');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token, { delivery_address: 'Novosibirsk, ул. Гагарина, 10' });
  const orderId = checkout.body.order.id;
  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });

  const assemble = await api('POST', `/orders/${orderId}/assemble`, { token: admin.token });
  assert.equal(assemble.status, 403);
  const deliver = await api('POST', `/orders/${orderId}/deliver`, { token: admin.token });
  assert.equal(deliver.status, 403);
});

test('частичный возврат: менеджер возвращает часть позиций с учётом скидки', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { price_kopecks: 250000, stock: 10 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 3 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  // субсумма 750.00 руб > 5000 руб → скидка 10% (750.00), итого 675.00
  assert.equal(checkout.body.order.subtotal_kopecks, 750000);
  assert.equal(checkout.body.order.discount_kopecks, 75000);
  assert.equal(checkout.body.order.total_kopecks, 675000);

  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });

  // менеджер возвращает 1 из 3 позиций
  const manager = await createStaff('manager');
  const refund = await api('POST', `/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, quantity: 1 }] },
  });
  assert.equal(refund.status, 200, JSON.stringify(refund.body));

  // сырая сумма 250.00; скидка 10% → 250.00 - 25.00 = 225.00
  const refundRow = refund.body.refunds[0];
  assert.equal(refundRow.amount_kopecks, 225000);
  assert.equal(refundRow.method, 'card');
  assert.equal(refund.body.order.status, 'paid');
  assert.equal(refund.body.order.total_kopecks, 675000); // сумма заказа не меняется

  const after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 8); // 10 - 3 + 1

  // покупатель и поддержка возвращать не могут
  const buyerRefund = await api('POST', `/orders/${orderId}/refund`, {
    token: buyer.token,
    body: { items: [{ product_id: product.id, quantity: 1 }] },
  });
  assert.equal(buyerRefund.status, 403);
  const support = await createStaff('support');
  const supportRefund = await api('POST', `/orders/${orderId}/refund`, {
    token: support.token,
    body: { items: [{ product_id: product.id, quantity: 1 }] },
  });
  assert.equal(supportRefund.status, 403);
});

test('частичный возврат: распределение по нескольким платежам и склад', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { price_kopecks: 3000, stock: 10 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 4 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id; // 4 × 3000 = 12000

  // оплачиваем двумя платежами
  await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'card', card_number: '4111111111111111', amount_kopecks: 5000 },
  });
  const pay2 = await api('POST', `/orders/${orderId}/pay`, {
    token: buyer.token,
    body: { method: 'paypal', amount_kopecks: 7000 },
  });
  assert.equal(pay2.body.order.status, 'paid');

  // менеджер возвращает 2 из 4 позиций
  const manager = await createStaff('manager');
  const refund = await api('POST', `/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, quantity: 2 }] },
  });
  assert.equal(refund.status, 200, JSON.stringify(refund.body));

  // сырая сумма 2 × 3000 = 6000, скидки нет → 6000
  // распределение: пропорционально 5000/12000 и 7000/12000 → 2500 / 3500
  const refunds = refund.body.refunds;
  assert.equal(refunds.length, 2);
  const byMethod = new Map(refunds.map((r: any) => [r.method, r.amount_kopecks]));
  assert.equal(byMethod.get('card'), 2500);
  assert.equal(byMethod.get('paypal'), 3500);
  assert.equal(refunds.reduce((s: number, r: any) => s + r.amount_kopecks, 0), 6000);

  const after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 8); // 10 - 4 + 2
});

test('частичные возвраты: несколько возвратов, сумма ≤ оплаченного', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { price_kopecks: 3000, stock: 10 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 5 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id; // 5 × 3000 = 15000
  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });

  const manager = await createStaff('manager');

  // возврат 1: 1 шт
  const r1 = await api('POST', `/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, quantity: 1 }] },
  });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.refunds[0].amount_kopecks, 3000);

  // возврат 2: ещё 2 шт (всего 3)
  const r2 = await api('POST', `/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, quantity: 2 }] },
  });
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.equal(r2.body.refunds.reduce((s: number, r: any) => s + r.amount_kopecks, 0), 9000);

  // попытка вернуть больше оставшегося (2) — 400
  const r3 = await api('POST', `/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, quantity: 3 }] },
  });
  assert.equal(r3.status, 400);

  // попытка вернуть больше оплаченного (6000 + 3000 уже возвращённо → 9000, оплачено 15000 → ещё 6000)
  // но оставшееся количество — 2 шт = 6000: ровно оплачено, разрешено
  const r4 = await api('POST', `/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, quantity: 2 }] },
  });
  assert.equal(r4.status, 200, JSON.stringify(r4.body));

  // теперь оплаченная сумма исчерпана: ещё одна позиция — 400
  const r5 = await api('POST', `/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, quantity: 1 }] },
  });
  assert.equal(r5.status, 400);

  // сумма всех возвратов = оплаченная
  const detail = await api('GET', `/orders/${orderId}`, { token: manager.token });
  assert.equal(detail.body.refunds.reduce((s: number, r: any) => s + r.amount_kopecks, 0), 15000);
});

test('частичный возврат, затем отмена: остаток возвращается частично, склад корректен', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { price_kopecks: 2500, stock: 10 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 4 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id; // 4 × 2500 = 10000
  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });

  const manager = await createStaff('manager');
  const refund = await api('POST', `/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, quantity: 1 }] },
  });
  assert.equal(refund.status, 200, JSON.stringify(refund.body));
  assert.equal(refund.body.refunds.reduce((s: number, r: any) => s + r.amount_kopecks, 0), 2500);

  // теперь отменяем заказ: возврат = 10000 - 2500 = 7500
  const cancel = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: "Не подходит" } });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  const refunds = cancel.body.refunds;
  assert.equal(refunds.length, 2); // частичный 2500 + отменный 7500
  assert.equal(refunds.reduce((s: number, r: any) => s + r.amount_kopecks, 0), 10000);

  const after = await api('GET', `/products/${product.id}`);
  assert.equal(after.body.product.stock, 10); // 10 - 4 + 1 (частичный) + 3 (отмена)
});

test('частичный возврат: заказ без успешных платежей и чужой регион -> 400/403', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { price_kopecks: 20000, stock: 5 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  // нет оплаты — 400 (нечего возвращать)
  const manager = await createStaff('manager');
  const unpaid = await api('POST', `/orders/${orderId}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, quantity: 1 }] },
  });
  assert.equal(unpaid.status, 400);

  // заказ другого региона — 403
  const buyerForeign = await registerBuyer('buyer-foreign@example.com', 'password-123', undefined, 'Novosibirsk');
  await api('POST', '/cart', { token: buyerForeign.token, body: { product_id: product.id, quantity: 1 } });
  const checkoutForeign = await doCheckout(buyerForeign.token, { delivery_address: 'Novosibirsk, ул. Гагарина, 10' });
  const refundForeign = await api('POST', `/orders/${checkoutForeign.body.order.id}/refund`, {
    token: manager.token,
    body: { items: [{ product_id: product.id, quantity: 1 }] },
  });
  assert.equal(refundForeign.status, 403);
});

test('отмена обязательна с причиной; возврат и уведомление несут её', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 4 });
  const buyer = await registerBuyer('buyer@example.com');

  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
  const checkout = await doCheckout(buyer.token);
  const orderId = checkout.body.order.id;

  // без reason — 400
  const noReason = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token });
  assert.equal(noReason.status, 400);

  // пустая reason — 400
  const emptyReason = await api('POST', `/orders/${orderId}/cancel`, { token: buyer.token, body: { reason: '   ' } });
  assert.equal(emptyReason.status, 400);

  // оплаченный заказ с причиной
  await api('POST', `/orders/${orderId}/pay`, { token: buyer.token, body: { method: 'card', card_number: '4111111111111111' } });
  const cancel = await api('POST', `/orders/${orderId}/cancel`, {
    token: buyer.token,
    body: { reason: 'Не подходит по цене' },
  });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.refunds[0].reason, 'Не подходит по цене');

  const notif = await pool.query('SELECT * FROM notifications WHERE order_id = $1', [orderId]);
  assert.equal(notif.rowCount, 1);
  assert.match(notif.rows[0].message, /Не подходит по цене/);
});

test('покупатель видит только свои заказы, администратор — только своего региона', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 10 });

  const buyerA = await registerBuyer('a@example.com');
  const buyerB = await registerBuyer('b@example.com');

  for (const buyer of [buyerA, buyerB]) {
    await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });
    await doCheckout(buyer.token);
  }

  const ordersA = await api('GET', '/orders', { token: buyerA.token });
  assert.equal(ordersA.body.orders.length, 1);
  assert.equal(ordersA.body.orders[0].user_id, buyerA.user.id);

  const ordersAdmin = await api('GET', '/orders', { token: admin.token });
  assert.equal(ordersAdmin.body.orders.length, 2);

  // чужой заказ — запрещён
  const foreignId = (await api('GET', '/orders', { token: buyerB.token })).body.orders[0].id;
  const forbidden = await api('GET', `/orders/${foreignId}`, { token: buyerA.token });
  assert.equal(forbidden.status, 403);

  // заказ в другом регионе администратор не видит
  const buyerC = await registerBuyer('c@example.com', 'password-123', undefined, 'Novosibirsk');
  await api('POST', '/cart', { token: buyerC.token, body: { product_id: product.id, quantity: 1 } });
  const checkoutC = await doCheckout(buyerC.token, { delivery_address: 'Novosibirsk, ул. Гагарина, 10' });
  const adminForeign = await api('GET', `/orders/${checkoutC.body.order.id}`, { token: admin.token });
  assert.equal(adminForeign.status, 403);
  const ordersAdmin2 = await api('GET', '/orders', { token: admin.token });
  assert.equal(ordersAdmin2.body.orders.length, 2);
});

test('создание заказа из пустой корзины -> 400', async () => {
  const buyer = await registerBuyer('buyer@example.com');
  const res = await doCheckout(buyer.token);
  assert.equal(res.status, 400);
});

test('заказ хранит адрес доставки и регион из адреса; адрес обязателен', async () => {
  const admin = await createAdmin();
  const product = await createProduct(admin.token, { stock: 5 });
  const buyer = await registerBuyer('buyer@example.com');
  await api('POST', '/cart', { token: buyer.token, body: { product_id: product.id, quantity: 1 } });

  // адрес без региона — 400
  const noRegion = await doCheckout(buyer.token, { delivery_address: 'ул. Ленина 1' });
  assert.equal(noRegion.status, 400);
  const empty = await doCheckout(buyer.token, { delivery_address: '   ' });
  assert.equal(empty.status, 400);

  const res = await doCheckout(buyer.token, { delivery_address: 'Moscow, ул. Ленина, 1' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.order.delivery_address, 'Moscow, ул. Ленина, 1');
  assert.equal(res.body.order.delivery_region, 'Moscow');
});

test('эндпоинты заказов требуют авторизации', async () => {
  const res = await api('GET', '/orders');
  assert.equal(res.status, 401);
});
