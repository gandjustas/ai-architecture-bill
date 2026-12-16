import { before, after, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import {
  app, setup, sentNotifications,
  ADMIN_EMAIL, ADMIN_PASSWORD, MANAGER_EMAIL, MANAGER_PASSWORD, SUPPORT_EMAIL, SUPPORT_PASSWORD,
} from '../src/app.ts';
import { pool } from '../src/db.ts';

let server: Server;
let base: string;

async function api(method: string, path: string, opts: { token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  return { status: res.status, body: await res.json() };
}

async function buyerToken(email = 'buyer@test.ru') {
  await api('POST', '/register', { body: { email, password: 'secret123' } });
  const { body } = await api('POST', '/login', { body: { email, password: 'secret123' } });
  return body.token as string;
}

async function adminToken() {
  const { body } = await api('POST', '/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  return body.token as string;
}

async function managerToken() {
  const { body } = await api('POST', '/login', { body: { email: MANAGER_EMAIL, password: MANAGER_PASSWORD } });
  return body.token as string;
}

async function supportToken() {
  const { body } = await api('POST', '/login', { body: { email: SUPPORT_EMAIL, password: SUPPORT_PASSWORD } });
  return body.token as string;
}

async function createProduct(token: string, name: string, priceKopecks: number, stock: number, currency?: string) {
  const { body } = await api('POST', '/products', { token, body: { name, priceKopecks, stock, currency } });
  return body.id as number;
}

const MSK_ADDRESS = { region: 'MSK', city: 'Москва', street: 'Тверская 1' };
const SPB_ADDRESS = { region: 'SPB', city: 'Санкт-Петербург', street: 'Невский 1' };

async function checkout(token: string, promoCode?: string, address: unknown = MSK_ADDRESS) {
  return api('POST', '/orders', { token, body: { promoCode, address } });
}

async function login(email: string, password: string) {
  const { body } = await api('POST', '/login', { body: { email, password } });
  return body.token as string;
}

before(async () => {
  await setup();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

beforeEach(async () => {
  await pool.query('TRUNCATE users, products RESTART IDENTITY CASCADE');
  sentNotifications.length = 0;
  await setup();
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

it('регистрирует покупателя и входит по паролю', async () => {
  const reg = await api('POST', '/register', { body: { email: 'a@test.ru', password: 'secret123' } });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.role, 'buyer');

  const dup = await api('POST', '/register', { body: { email: 'a@test.ru', password: 'secret123' } });
  assert.equal(dup.status, 409);

  const login = await api('POST', '/login', { body: { email: 'a@test.ru', password: 'secret123' } });
  assert.equal(login.status, 200);
  assert.ok(login.body.token);

  const bad = await api('POST', '/login', { body: { email: 'a@test.ru', password: 'wrong-pass' } });
  assert.equal(bad.status, 401);

  const noAuth = await api('GET', '/cart');
  assert.equal(noAuth.status, 401);
});

it('админ управляет каталогом, покупатель — нет', async () => {
  const buyer = await buyerToken();
  const admin = await adminToken();

  const forbidden = await api('POST', '/products', { token: buyer, body: { name: 'X', priceKopecks: 100, stock: 1 } });
  assert.equal(forbidden.status, 403);

  const created = await api('POST', '/products', { token: admin, body: { name: 'Чайник', priceKopecks: 199900, stock: 5 } });
  assert.equal(created.status, 201);
  assert.equal(created.body.priceKopecks, 199900);

  const patched = await api('PATCH', `/products/${created.body.id}`, { token: admin, body: { priceKopecks: 150000, stock: 7 } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.priceKopecks, 150000);
  assert.equal(patched.body.stock, 7);

  const catalog = await api('GET', '/products');
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.body, [{ id: created.body.id, name: 'Чайник', priceKopecks: 150000, currency: 'RUB', stock: 7 }]);
});

it('товар имеет валюту RUB, USD или EUR, по умолчанию RUB', async () => {
  const admin = await adminToken();

  const usd = await api('POST', '/products', { token: admin, body: { name: 'Mouse', priceKopecks: 2599, stock: 3, currency: 'USD' } });
  assert.equal(usd.status, 201);
  assert.equal(usd.body.currency, 'USD');

  const def = await api('POST', '/products', { token: admin, body: { name: 'Мышь', priceKopecks: 150000, stock: 3 } });
  assert.equal(def.body.currency, 'RUB');

  const bad = await api('POST', '/products', { token: admin, body: { name: 'X', priceKopecks: 100, stock: 1, currency: 'GBP' } });
  assert.equal(bad.status, 400);

  const patched = await api('PATCH', `/products/${def.body.id}`, { token: admin, body: { currency: 'EUR' } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.currency, 'EUR');
  const badPatch = await api('PATCH', `/products/${def.body.id}`, { token: admin, body: { currency: 'GBP' } });
  assert.equal(badPatch.status, 400);
});

it('нельзя оформить заказ из товаров в разных валютах', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const rub = await createProduct(admin, 'Мышь', 150000, 10, 'RUB');
  const usd = await createProduct(admin, 'Mouse', 2599, 10, 'USD');
  await api('POST', '/cart/items', { token: buyer, body: { productId: rub, quantity: 1 } });
  await api('POST', '/cart/items', { token: buyer, body: { productId: usd, quantity: 1 } });

  const cart = await api('GET', '/cart', { token: buyer });
  assert.equal(cart.body.totalKopecks, null);

  const order = await checkout(buyer);
  assert.equal(order.status, 409);

  const catalog = await api('GET', '/products');
  assert.equal(catalog.body.find((p: any) => p.id === rub).stock, 10);
  assert.equal(catalog.body.find((p: any) => p.id === usd).stock, 10);
  const orders = await api('GET', '/orders', { token: buyer });
  assert.deepEqual(orders.body, []);
});

it('заказ в USD оплачивается и возвращается через PayPal в валюте заказа', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Mouse', 2599, 5, 'USD');
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 2 } });
  const { body: order } = await checkout(buyer);
  assert.equal(order.currency, 'USD');
  assert.equal(order.totalKopecks, 5198);

  const paid = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com' } });
  assert.equal(paid.status, 200);
  assert.equal(paid.body.currency, 'USD');

  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 200);
  assert.match(cancel.body.refunds[0].allocations[0].providerRefundId, /^RE-/);
  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 5);
  assert.match(sentNotifications[0].message, /51\.98 USD/);
});

it('заказ в EUR оплачивается и возвращается картой в валюте заказа', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Maus', 1999, 5, 'EUR');
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);
  assert.equal(order.currency, 'EUR');

  const paid = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  assert.equal(paid.status, 200);

  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 200);
  assert.match(cancel.body.refunds[0].allocations[0].providerRefundId, /^RFND-EUR-/);
  assert.match(sentNotifications[0].message, /19\.99 EUR/);
});

it('покупатель складывает товары в корзину и удаляет их', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);

  const add = await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 2 } });
  assert.equal(add.status, 200);
  assert.equal(add.body.totalKopecks, 300000);

  const more = await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  assert.equal(more.body.items[0].quantity, 3);
  assert.equal(more.body.totalKopecks, 450000);

  const missing = await api('POST', '/cart/items', { token: buyer, body: { productId: 999, quantity: 1 } });
  assert.equal(missing.status, 404);

  const removed = await api('DELETE', `/cart/items/${pid}`, { token: buyer });
  assert.deepEqual(removed.body.items, []);
  assert.equal(removed.body.totalKopecks, 0);
});

it('оформляет заказ из корзины, списывает остатки и очищает корзину', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const p1 = await createProduct(admin, 'Мышь', 150000, 10);
  const p2 = await createProduct(admin, 'Коврик', 50000, 4);

  await api('POST', '/cart/items', { token: buyer, body: { productId: p1, quantity: 2 } });
  await api('POST', '/cart/items', { token: buyer, body: { productId: p2, quantity: 1 } });

  const order = await checkout(buyer);
  assert.equal(order.status, 201);
  assert.equal(order.body.status, 'pending');
  assert.equal(order.body.totalKopecks, 350000);
  assert.deepEqual(order.body.items, [
    { productId: p1, quantity: 2, returnedQuantity: 0, priceKopecks: 150000 },
    { productId: p2, quantity: 1, returnedQuantity: 0, priceKopecks: 50000 },
  ]);

  const catalog = await api('GET', '/products');
  assert.equal(catalog.body.find((p: any) => p.id === p1).stock, 8);
  assert.equal(catalog.body.find((p: any) => p.id === p2).stock, 3);

  const cart = await api('GET', '/cart', { token: buyer });
  assert.deepEqual(cart.body.items, []);
});

it('не оформляет заказ при нехватке остатка и сохраняет корзину', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 1);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 2 } });

  const order = await checkout(buyer);
  assert.equal(order.status, 409);

  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 1);
  const cart = await api('GET', '/cart', { token: buyer });
  assert.equal(cart.body.items[0].quantity, 2);
  const orders = await api('GET', '/orders', { token: buyer });
  assert.deepEqual(orders.body, []);
});

it('скидка 10% при сумме больше 5000 рублей, ровно 5000 — без скидки', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const big = await createProduct(admin, 'Дорогой', 600000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: big, quantity: 1 } });
  const { body: order } = await checkout(buyer);
  assert.equal(order.subtotalKopecks, 600000);
  assert.equal(order.discountKopecks, 60000);
  assert.equal(order.totalKopecks, 540000);

  const exact = await createProduct(admin, 'Ровно 5000', 500000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: exact, quantity: 1 } });
  const { body: boundary } = await checkout(buyer);
  assert.equal(boundary.discountKopecks, 0);
  assert.equal(boundary.totalKopecks, 500000);

  const usd = await createProduct(admin, 'Dear', 15000, 10, 'USD');
  await api('POST', '/cart/items', { token: buyer, body: { productId: usd, quantity: 1 } });
  const { body: usdOrder } = await checkout(buyer);
  assert.equal(usdOrder.currency, 'USD');
  assert.equal(usdOrder.discountKopecks, 1500);
  assert.equal(usdOrder.totalKopecks, 13500);
});

it('промокод SALE20 даёт 20%, скидки не складываются', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 300000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer, 'SALE20');
  assert.equal(order.promoCode, 'SALE20');
  assert.equal(order.discountKopecks, 60000);
  assert.equal(order.totalKopecks, 240000);

  const big = await createProduct(admin, 'Дорогой', 600000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: big, quantity: 1 } });
  const { body: both } = await checkout(buyer, 'SALE20');
  assert.equal(both.discountKopecks, 120000);
  assert.equal(both.totalKopecks, 480000);

  const bad = await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  assert.equal(bad.status, 200);
  const unknown = await checkout(buyer, 'SALE30');
  assert.equal(unknown.status, 400);
  const orders = await api('GET', '/orders', { token: buyer });
  assert.equal(orders.body.length, 2);
});

it('оплата, возврат и минимальная сумма работают с суммой после скидки', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();

  const pid = await createProduct(admin, 'Мышь', 300000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer, 'SALE20');
  assert.equal(order.totalKopecks, 240000);

  const paid = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  assert.equal(paid.status, 200);
  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 200);
  assert.match(cancel.body.refunds[0].allocations[0].providerRefundId, /-240000$/);
  assert.match(sentNotifications[0].message, /2400\.00 RUB/);

  const cheap = await createProduct(admin, 'Немного дороже минимума', 11000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: cheap, quantity: 1 } });
  const { body: small } = await checkout(buyer, 'SALE20');
  assert.equal(small.totalKopecks, 8800);
  const pay = await api('POST', `/orders/${small.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  assert.equal(pay.status, 409);
});

it('не оформляет заказ из пустой корзины', async () => {
  const buyer = await buyerToken();
  const order = await checkout(buyer);
  assert.equal(order.status, 400);
});

it('оплачивает заказ картой через заглушку шлюза', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);

  const declined = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '123' } });
  assert.equal(declined.status, 402);
  const stillPending = await api('GET', `/orders/${order.id}`, { token: buyer });
  assert.equal(stillPending.body.status, 'pending');
  assert.equal(stillPending.body.paidKopecks, 0);

  const paid = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  assert.equal(paid.status, 200);
  assert.equal(paid.body.status, 'paid');
  assert.equal(paid.body.payments[0].method, 'card');

  const again = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  assert.equal(again.status, 409);
});

it('оплачивает заказ через PayPal', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150050, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);

  const declined = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'not-an-email' } });
  assert.equal(declined.status, 402);
  const stillPending = await api('GET', `/orders/${order.id}`, { token: buyer });
  assert.equal(stillPending.body.status, 'pending');

  const paid = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com' } });
  assert.equal(paid.status, 200);
  assert.equal(paid.body.status, 'paid');
  assert.equal(paid.body.payments[0].method, 'paypal');

  const again = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com' } });
  assert.equal(again.status, 409);
});

it('нельзя оплатить заказ ниже минимума (100 RUB / 2 USD / 2 EUR), ровно на минимуме — можно', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const cases = [
    { currency: 'RUB', below: 9999, min: 10000 },
    { currency: 'USD', below: 199, min: 200 },
    { currency: 'EUR', below: 199, min: 200 },
  ];
  for (const { currency, below, min } of cases) {
    const cheap = await createProduct(admin, `Дешёвый ${currency}`, below, 100, currency);
    await api('POST', '/cart/items', { token: buyer, body: { productId: cheap, quantity: 1 } });
    const { body: smallOrder } = await checkout(buyer);

    const byCard = await api('POST', `/orders/${smallOrder.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
    assert.equal(byCard.status, 409);
    const byPaypal = await api('POST', `/orders/${smallOrder.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com' } });
    assert.equal(byPaypal.status, 409);
    const stillPending = await api('GET', `/orders/${smallOrder.id}`, { token: buyer });
    assert.equal(stillPending.body.status, 'pending');

    const exact = await createProduct(admin, `Ровно минимум ${currency}`, min, 100, currency);
    await api('POST', '/cart/items', { token: buyer, body: { productId: exact, quantity: 1 } });
    const { body: minOrder } = await checkout(buyer);
    const paid = await api('POST', `/orders/${minOrder.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.status, 'paid');
  }
});

it('заказ оплачивается частями разными способами, без суммы — весь остаток', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 350000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);

  const part1 = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444', amountKopecks: 100000 } });
  assert.equal(part1.status, 200);
  assert.equal(part1.body.status, 'pending');
  assert.equal(part1.body.paidKopecks, 100000);

  const part2 = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com', amountKopecks: 150000 } });
  assert.equal(part2.status, 200);
  assert.equal(part2.body.status, 'pending');
  assert.equal(part2.body.paidKopecks, 250000);

  const rest = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  assert.equal(rest.status, 200);
  assert.equal(rest.body.status, 'paid');
  assert.equal(rest.body.paidKopecks, 350000);
  assert.deepEqual(rest.body.payments.map((p: any) => [p.method, p.amountKopecks]), [
    ['card', 100000], ['paypal', 150000], ['card', 100000],
  ]);

  const more = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444', amountKopecks: 1 } });
  assert.equal(more.status, 409);
});

it('переплата и некорректная сумма платежа запрещены', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);

  const over = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444', amountKopecks: 200000 } });
  assert.equal(over.status, 409);
  const zero = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444', amountKopecks: 0 } });
  assert.equal(zero.status, 400);
  const negative = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444', amountKopecks: -5 } });
  assert.equal(negative.status, 400);

  const still = await api('GET', `/orders/${order.id}`, { token: buyer });
  assert.equal(still.body.status, 'pending');
  assert.equal(still.body.paidKopecks, 0);
});

it('параллельные платежи не допускают переплаты', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);

  const results = await Promise.all([
    api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444', amountKopecks: 100000 } }),
    api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com', amountKopecks: 100000 } }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const after = await api('GET', `/orders/${order.id}`, { token: buyer });
  assert.equal(after.body.paidKopecks, 100000);
  assert.equal(after.body.status, 'pending');
});

it('при отмене возвращаются все успешные платежи разными провайдерами', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 300000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444', amountKopecks: 100000 } });
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com', amountKopecks: 200000 } });

  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'cancelled');
  assert.equal(cancel.body.payments.length, 2);
  assert.match(cancel.body.refunds[0].allocations[0].providerRefundId, /^RFND-.*-100000$/);
  assert.match(cancel.body.refunds[0].allocations[1].providerRefundId, /^RE-/);

  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 10);
  assert.equal(sentNotifications.length, 1);
  assert.match(sentNotifications[0].message, /3000\.00 RUB/);
  assert.match(sentNotifications[0].message, /RFND-/);
  assert.match(sentNotifications[0].message, /RE-/);
});

it('при отмене частично оплаченного заказа возвращается оплаченная часть', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 300000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com', amountKopecks: 50000 } });

  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'cancelled');
  assert.match(cancel.body.refunds[0].allocations[0].providerRefundId, /^RE-/);
  assert.match(sentNotifications[0].message, /500\.00 RUB/);
  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 10);
});

it('менеджер возвращает часть позиций без отмены, возвратов может быть несколько', async () => {
  const admin = await adminToken();
  const manager = await managerToken();
  const buyer = await buyerToken();
  const p1 = await createProduct(admin, 'Мышь', 150000, 10);
  const p2 = await createProduct(admin, 'Коврик', 50000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: p1, quantity: 2 } });
  await api('POST', '/cart/items', { token: buyer, body: { productId: p2, quantity: 1 } });
  const { body: order } = await checkout(buyer);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });

  const first = await api('POST', `/orders/${order.id}/refund`, { token: manager, body: { reason: 'брак', items: [{ productId: p1, quantity: 1 }] } });
  assert.equal(first.status, 200);
  assert.equal(first.body.status, 'paid');
  assert.equal(first.body.refunds.length, 1);
  assert.equal(first.body.refunds[0].amountKopecks, 150000);
  assert.equal(first.body.refunds[0].reason, 'брак');
  assert.deepEqual(first.body.refunds[0].items, [{ productId: p1, quantity: 1 }]);
  assert.equal(first.body.refunds[0].allocations[0].method, 'card');
  assert.equal(first.body.refundedKopecks, 150000);
  assert.equal(first.body.items.find((i: any) => i.productId === p1).returnedQuantity, 1);

  const second = await api('POST', `/orders/${order.id}/refund`, { token: manager, body: { reason: 'не подошло', items: [{ productId: p2, quantity: 1 }] } });
  assert.equal(second.status, 200);
  assert.equal(second.body.status, 'paid');
  assert.equal(second.body.refunds.length, 2);
  assert.equal(second.body.refundedKopecks, 200000);

  const catalog = await api('GET', '/products');
  assert.equal(catalog.body.find((p: any) => p.id === p1).stock, 9);
  assert.equal(catalog.body.find((p: any) => p.id === p2).stock, 10);

  const tooMuch = await api('POST', `/orders/${order.id}/refund`, { token: manager, body: { reason: 'брак', items: [{ productId: p1, quantity: 2 }] } });
  assert.equal(tooMuch.status, 400);
});

it('возврат считается пропорционально скидке заказа', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Дорогой', 300000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 2 } });
  const { body: order } = await checkout(buyer);
  assert.equal(order.subtotalKopecks, 600000);
  assert.equal(order.totalKopecks, 540000);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });

  const refund = await api('POST', `/orders/${order.id}/refund`, { token: admin, body: { reason: 'брак', items: [{ productId: pid, quantity: 1 }] } });
  assert.equal(refund.status, 200);
  assert.equal(refund.body.refunds[0].amountKopecks, 270000);

  const rest = await api('POST', `/orders/${order.id}/refund`, { token: admin, body: { reason: 'брак', items: [{ productId: pid, quantity: 1 }] } });
  assert.equal(rest.body.refundedKopecks, 540000);
  const more = await api('POST', `/orders/${order.id}/refund`, { token: admin, body: { reason: 'брак', items: [{ productId: pid, quantity: 1 }] } });
  assert.equal(more.status, 400);
});

it('возврат не больше оплаченного и распределяется по платежам', async () => {
  const admin = await adminToken();
  const manager = await managerToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 2 } });
  const { body: order } = await checkout(buyer);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444', amountKopecks: 100000 } });
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com', amountKopecks: 200000 } });

  const refund = await api('POST', `/orders/${order.id}/refund`, { token: manager, body: { reason: 'брак', items: [{ productId: pid, quantity: 1 }] } });
  assert.equal(refund.status, 200);
  assert.equal(refund.body.refunds[0].amountKopecks, 150000);
  assert.deepEqual(refund.body.refunds[0].allocations.map((a: any) => [a.method, a.amountKopecks]), [
    ['card', 100000], ['paypal', 50000],
  ]);
  assert.deepEqual(refund.body.payments.map((p: any) => p.refundedKopecks), [100000, 50000]);

  const rest = await api('POST', `/orders/${order.id}/refund`, { token: manager, body: { reason: 'брак', items: [{ productId: pid, quantity: 1 }] } });
  assert.equal(rest.body.refunds[1].amountKopecks, 150000);
  assert.deepEqual(rest.body.payments.map((p: any) => p.refundedKopecks), [100000, 200000]);
  assert.equal(rest.body.refundedKopecks, 300000);
});

it('возврат частично оплаченного заказа ограничен оплаченной суммой', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 300000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444', amountKopecks: 100000 } });

  const refund = await api('POST', `/orders/${order.id}/refund`, { token: admin, body: { reason: 'брак', items: [{ productId: pid, quantity: 1 }] } });
  assert.equal(refund.status, 200);
  assert.equal(refund.body.refunds[0].amountKopecks, 100000);
  assert.equal(refund.body.status, 'pending');
  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 10);
});

it('после частичного возврата отмена возвращает только остаток', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 2 } });
  const { body: order } = await checkout(buyer);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  await api('POST', `/orders/${order.id}/refund`, { token: admin, body: { reason: 'брак', items: [{ productId: pid, quantity: 1 }] } });

  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.refundedKopecks, 300000);
  assert.equal(cancel.body.refunds.length, 2);
  assert.equal(cancel.body.refunds[1].amountKopecks, 150000);
  assert.match(cancel.body.refunds[1].allocations[0].providerRefundId, /-150000$/);
  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 10);
  assert.match(sentNotifications[0].message, /1500\.00 RUB/);

  const afterCancel = await api('POST', `/orders/${order.id}/refund`, { token: admin, body: { reason: 'брак', items: [{ productId: pid, quantity: 1 }] } });
  assert.equal(afterCancel.status, 409);
});

it('возврат позиций: права, регион и валидация', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  const items = [{ productId: pid, quantity: 1 }];

  const byBuyer = await api('POST', `/orders/${order.id}/refund`, { token: buyer, body: { reason: 'брак', items } });
  assert.equal(byBuyer.status, 403);
  const bySupport = await api('POST', `/orders/${order.id}/refund`, { token: await supportToken(), body: { reason: 'брак', items } });
  assert.equal(bySupport.status, 403);
  const spbManager = await login('manager-spb@shop.test', 'manager123');
  const foreign = await api('POST', `/orders/${order.id}/refund`, { token: spbManager, body: { reason: 'брак', items } });
  assert.equal(foreign.status, 404);
  const noReason = await api('POST', `/orders/${order.id}/refund`, { token: admin, body: { items } });
  assert.equal(noReason.status, 400);
  const emptyItems = await api('POST', `/orders/${order.id}/refund`, { token: admin, body: { reason: 'брак', items: [] } });
  assert.equal(emptyItems.status, 400);
  const unknownProduct = await api('POST', `/orders/${order.id}/refund`, { token: admin, body: { reason: 'брак', items: [{ productId: 999, quantity: 1 }] } });
  assert.equal(unknownProduct.status, 400);

  const still = await api('GET', `/orders/${order.id}`, { token: buyer });
  assert.equal(still.body.refundedKopecks, 0);
  assert.equal(still.body.status, 'paid');
});

it('требует известный способ оплаты', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);

  const bad = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'crypto' } });
  assert.equal(bad.status, 400);
  const missing = await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { cardNumber: '1111222233334444' } });
  assert.equal(missing.status, 400);
  const stillPending = await api('GET', `/orders/${order.id}`, { token: buyer });
  assert.equal(stillPending.body.status, 'pending');
});

it('отменяет неоплаченный заказ и возвращает остатки на склад', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 3 } });
  const { body: order } = await checkout(buyer);

  const cancelled = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'cancelled');

  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 10);

  const again = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(again.status, 409);

  assert.equal(sentNotifications.length, 1);
  assert.equal(sentNotifications[0].to, 'buyer@test.ru');
  assert.match(sentNotifications[0].message, /отменён/);
});

it('отменяет оплаченный картой заказ с возвратом через карточный шлюз', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 2 } });
  const { body: order } = await checkout(buyer);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });

  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'cancelled');
  assert.equal(cancel.body.payments[0].method, 'card');
  assert.match(cancel.body.refunds[0].allocations[0].providerRefundId, /^RFND-/);
  assert.equal(cancel.body.cancelReason, 'передумал');

  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 10);

  assert.equal(sentNotifications.length, 1);
  assert.equal(sentNotifications[0].to, 'buyer@test.ru');
  assert.match(sentNotifications[0].message, /возврат/);
  assert.match(sentNotifications[0].message, /Причина: передумал/);
});

it('отменяет оплаченный через PayPal заказ с возвратом через PayPal', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150050, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com' } });

  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'cancelled');
  assert.equal(cancel.body.payments[0].method, 'paypal');
  assert.match(cancel.body.refunds[0].allocations[0].providerRefundId, /^RE-/);

  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 10);
  assert.equal(sentNotifications.length, 1);
});

it('админ помечает оплаченный заказ доставленным, после доставки отмена запрещена', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);

  const tooEarly = await api('POST', `/orders/${order.id}/deliver`, { token: admin });
  assert.equal(tooEarly.status, 409);
  const notAdmin = await api('POST', `/orders/${order.id}/deliver`, { token: buyer });
  assert.equal(notAdmin.status, 403);

  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  const delivered = await api('POST', `/orders/${order.id}/deliver`, { token: admin });
  assert.equal(delivered.status, 200);
  assert.equal(delivered.body.status, 'delivered');

  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 409);
  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 9);
  assert.equal(sentNotifications.length, 0);

  const missing = await api('POST', '/orders/999/deliver', { token: admin });
  assert.equal(missing.status, 404);
});

it('адрес доставки обязателен, регион заказа берётся из адреса', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });

  const noAddress = await api('POST', '/orders', { token: buyer });
  assert.equal(noAddress.status, 400);
  const badAddress = await api('POST', '/orders', { token: buyer, body: { address: { region: 'MSK', city: 'Москва' } } });
  assert.equal(badAddress.status, 400);

  const { body: mskOrder } = await checkout(buyer);
  assert.equal(mskOrder.region, 'MSK');
  assert.deepEqual(mskOrder.deliveryAddress, MSK_ADDRESS);

  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: spbOrder } = await checkout(buyer, undefined, SPB_ADDRESS);
  assert.equal(spbOrder.region, 'SPB');

  const mine = await api('GET', '/orders', { token: buyer });
  assert.deepEqual(mine.body.map((o: any) => o.id).sort(), [mskOrder.id, spbOrder.id].sort());
});

it('менеджер и админ видят и отменяют только заказы своего региона', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);

  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: mskOrder } = await checkout(buyer);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: spbOrder } = await checkout(buyer, undefined, SPB_ADDRESS);
  await api('POST', `/orders/${spbOrder.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });

  const mskManager = await managerToken();
  const spbManager = await login('manager-spb@shop.test', 'manager123');
  const spbAdmin = await login('admin-spb@shop.test', 'admin123');

  const mskList = await api('GET', '/orders', { token: mskManager });
  assert.deepEqual(mskList.body.map((o: any) => o.id), [mskOrder.id]);
  const spbList = await api('GET', '/orders', { token: spbManager });
  assert.deepEqual(spbList.body.map((o: any) => o.id), [spbOrder.id]);
  const adminList = await api('GET', '/orders', { token: admin });
  assert.deepEqual(adminList.body.map((o: any) => o.id), [mskOrder.id]);

  const foreignView = await api('GET', `/orders/${spbOrder.id}`, { token: admin });
  assert.equal(foreignView.status, 404);
  const foreignCancel = await api('POST', `/orders/${spbOrder.id}/cancel`, { token: admin, body: { reason: 'жалоба клиента' } });
  assert.equal(foreignCancel.status, 404);
  const foreignAssemble = await api('POST', `/orders/${spbOrder.id}/assemble`, { token: mskManager });
  assert.equal(foreignAssemble.status, 404);
  const foreignDeliver = await api('POST', `/orders/${spbOrder.id}/deliver`, { token: admin });
  assert.equal(foreignDeliver.status, 404);

  const ownCancel = await api('POST', `/orders/${spbOrder.id}/cancel`, { token: spbAdmin, body: { reason: 'жалоба клиента' } });
  assert.equal(ownCancel.status, 200);
  assert.equal(ownCancel.body.status, 'cancelled');
  assert.match(ownCancel.body.refunds[0].allocations[0].providerRefundId, /^RFND-/);
  assert.equal(sentNotifications[0].to, 'buyer@test.ru');
});

it('поддержка видит платежи только своего региона', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);

  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: mskOrder } = await checkout(buyer);
  await api('POST', `/orders/${mskOrder.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: spbOrder } = await checkout(buyer, undefined, SPB_ADDRESS);
  await api('POST', `/orders/${spbOrder.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'buyer@paypal.com' } });

  const mskSupport = await supportToken();
  const spbSupport = await login('support-spb@shop.test', 'support123');

  const mskPayments = await api('GET', '/payments', { token: mskSupport });
  assert.deepEqual(mskPayments.body.map((p: any) => p.orderId), [mskOrder.id]);
  const spbPayments = await api('GET', '/payments', { token: spbSupport });
  assert.deepEqual(spbPayments.body.map((p: any) => p.orderId), [spbOrder.id]);
  const adminPayments = await api('GET', '/payments', { token: admin });
  assert.deepEqual(adminPayments.body.map((p: any) => p.orderId), [mskOrder.id]);
});

it('причина отмены обязательна', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);

  const noReason = await api('POST', `/orders/${order.id}/cancel`, { token: buyer });
  assert.equal(noReason.status, 400);
  const emptyReason = await api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: '   ' } });
  assert.equal(emptyReason.status, 400);
  const still = await api('GET', `/orders/${order.id}`, { token: buyer });
  assert.equal(still.body.status, 'pending');
  assert.equal(still.body.cancelReason, null);
});

it('после начала сборки отмена запрещена и покупателю, и админу', async () => {
  const admin = await adminToken();
  const manager = await managerToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);

  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: paidOrder } = await checkout(buyer);
  await api('POST', `/orders/${paidOrder.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });

  const notAllowed = await api('POST', `/orders/${paidOrder.id}/assemble`, { token: buyer });
  assert.equal(notAllowed.status, 403);
  const supportNotAllowed = await api('POST', `/orders/${paidOrder.id}/assemble`, { token: await supportToken() });
  assert.equal(supportNotAllowed.status, 403);

  const assembled = await api('POST', `/orders/${paidOrder.id}/assemble`, { token: manager });
  assert.equal(assembled.status, 200);
  assert.equal(assembled.body.assemblyStarted, true);

  const buyerCancel = await api('POST', `/orders/${paidOrder.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(buyerCancel.status, 409);
  const adminCancel = await api('POST', `/orders/${paidOrder.id}/cancel`, { token: admin, body: { reason: 'жалоба клиента' } });
  assert.equal(adminCancel.status, 409);
  const order = await api('GET', `/orders/${paidOrder.id}`, { token: buyer });
  assert.equal(order.body.status, 'paid');
  assert.equal(order.body.payments[0].refundedKopecks, 0);
  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 9);
  assert.equal(sentNotifications.length, 0);

  const delivered = await api('POST', `/orders/${paidOrder.id}/deliver`, { token: admin });
  assert.equal(delivered.status, 200);
  const assembleDelivered = await api('POST', `/orders/${paidOrder.id}/assemble`, { token: manager });
  assert.equal(assembleDelivered.status, 409);
  const missing = await api('POST', '/orders/999/assemble', { token: manager });
  assert.equal(missing.status, 404);
});

it('неоплаченный заказ после начала сборки отменить нельзя, до начала — можно', async () => {
  const admin = await adminToken();
  const manager = await managerToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);

  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order1 } = await checkout(buyer);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order2 } = await checkout(buyer);

  const ok = await api('POST', `/orders/${order1.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(ok.status, 200);

  const assembled = await api('POST', `/orders/${order2.id}/assemble`, { token: manager });
  assert.equal(assembled.status, 200);
  const cancel = await api('POST', `/orders/${order2.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 409);
  const still = await api('GET', `/orders/${order2.id}`, { token: buyer });
  assert.equal(still.body.status, 'pending');

  const assembleCancelled = await api('POST', `/orders/${order1.id}/assemble`, { token: manager });
  assert.equal(assembleCancelled.status, 409);
});

it('параллельная отмена возвращает остатки ровно один раз', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken();
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 3 } });
  const { body: order } = await checkout(buyer);

  const results = await Promise.all([
    api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } }),
    api('POST', `/orders/${order.id}/cancel`, { token: buyer, body: { reason: 'передумал' } }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 10);
});

it('покупатель видит только свои заказы, админ — все', async () => {
  const admin = await adminToken();
  const buyer1 = await buyerToken('one@test.ru');
  const buyer2 = await buyerToken('two@test.ru');
  const pid = await createProduct(admin, 'Мышь', 150000, 10);

  await api('POST', '/cart/items', { token: buyer1, body: { productId: pid, quantity: 1 } });
  const { body: order1 } = await checkout(buyer1);
  await api('POST', '/cart/items', { token: buyer2, body: { productId: pid, quantity: 2 } });
  const { body: order2 } = await checkout(buyer2);

  const list1 = await api('GET', '/orders', { token: buyer1 });
  assert.deepEqual(list1.body.map((o: any) => o.id), [order1.id]);

  const listAdmin = await api('GET', '/orders', { token: admin });
  assert.deepEqual(listAdmin.body.map((o: any) => o.id).sort(), [order1.id, order2.id].sort());

  const foreign = await api('GET', `/orders/${order2.id}`, { token: buyer1 });
  assert.equal(foreign.status, 404);
  const foreignCancel = await api('POST', `/orders/${order2.id}/cancel`, { token: buyer1, body: { reason: 'передумал' } });
  assert.equal(foreignCancel.status, 404);
  const foreignPay = await api('POST', `/orders/${order2.id}/pay`, { token: buyer1, body: { method: 'card', cardNumber: '1111222233334444' } });
  assert.equal(foreignPay.status, 404);

  const adminSees = await api('GET', `/orders/${order2.id}`, { token: admin });
  assert.equal(adminSees.status, 200);
});

it('менеджер видит все заказы, но не управляет ими', async () => {
  const admin = await adminToken();
  const manager = await managerToken();
  const buyer1 = await buyerToken('one@test.ru');
  const buyer2 = await buyerToken('two@test.ru');
  const pid = await createProduct(admin, 'Мышь', 150000, 10);

  await api('POST', '/cart/items', { token: buyer1, body: { productId: pid, quantity: 1 } });
  const { body: order1 } = await checkout(buyer1);
  await api('POST', '/cart/items', { token: buyer2, body: { productId: pid, quantity: 1 } });
  const { body: order2 } = await checkout(buyer2);

  const list = await api('GET', '/orders', { token: manager });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((o: any) => o.id).sort(), [order1.id, order2.id].sort());
  const single = await api('GET', `/orders/${order2.id}`, { token: manager });
  assert.equal(single.status, 200);

  const cancel = await api('POST', `/orders/${order1.id}/cancel`, { token: manager, body: { reason: 'передумал' } });
  assert.equal(cancel.status, 404);
  const deliver = await api('POST', `/orders/${order1.id}/deliver`, { token: manager });
  assert.equal(deliver.status, 403);
  const product = await api('POST', '/products', { token: manager, body: { name: 'X', priceKopecks: 100, stock: 1 } });
  assert.equal(product.status, 403);
});

it('админ отменяет чужой неоплаченный заказ, уведомление уходит покупателю', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken('victim@test.ru');
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 2 } });
  const { body: order } = await checkout(buyer);

  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: admin, body: { reason: 'жалоба клиента' } });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'cancelled');
  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 10);
  assert.equal(sentNotifications.length, 1);
  assert.equal(sentNotifications[0].to, 'victim@test.ru');
});

it('админ отменяет чужой оплаченный заказ с возвратом через провайдера оплаты', async () => {
  const admin = await adminToken();
  const buyer = await buyerToken('victim@test.ru');
  const pid = await createProduct(admin, 'Мышь', 150000, 10);
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: order } = await checkout(buyer);
  await api('POST', `/orders/${order.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'victim@paypal.com' } });

  const cancel = await api('POST', `/orders/${order.id}/cancel`, { token: admin, body: { reason: 'жалоба клиента' } });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'cancelled');
  assert.match(cancel.body.refunds[0].allocations[0].providerRefundId, /^RE-/);
  const catalog = await api('GET', '/products');
  assert.equal(catalog.body[0].stock, 10);
  assert.equal(sentNotifications.length, 1);
  assert.equal(sentNotifications[0].to, 'victim@test.ru');
  assert.match(sentNotifications[0].message, /возврат/);
});

it('поддержка видит платежи, но не может делать возврат', async () => {
  const admin = await adminToken();
  const support = await supportToken();
  const buyer = await buyerToken('victim@test.ru');
  const pid = await createProduct(admin, 'Мышь', 150000, 10);

  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: paidOrder } = await checkout(buyer);
  await api('POST', `/orders/${paidOrder.id}/pay`, { token: buyer, body: { method: 'card', cardNumber: '1111222233334444' } });
  await api('POST', '/cart/items', { token: buyer, body: { productId: pid, quantity: 1 } });
  const { body: refundedOrder } = await checkout(buyer);
  await api('POST', `/orders/${refundedOrder.id}/pay`, { token: buyer, body: { method: 'paypal', paypalEmail: 'victim@paypal.com' } });
  await api('POST', `/orders/${refundedOrder.id}/cancel`, { token: buyer, body: { reason: 'передумал' } });

  const payments = await api('GET', '/payments', { token: support });
  assert.equal(payments.status, 200);
  assert.equal(payments.body.length, 2);
  const card = payments.body.find((p: any) => p.orderId === paidOrder.id);
  assert.equal(card.method, 'card');
  assert.equal(card.status, 'paid');
  assert.match(card.paymentId, /^CARD-RUB-/);
  assert.equal(card.refundedKopecks, 0);
  const paypal = payments.body.find((p: any) => p.orderId === refundedOrder.id);
  assert.equal(paypal.method, 'paypal');
  assert.equal(paypal.status, 'cancelled');
  assert.equal(paypal.refundedKopecks, 150000);

  const orders = await api('GET', '/orders', { token: support });
  assert.equal(orders.status, 403);
  const order = await api('GET', `/orders/${paidOrder.id}`, { token: support });
  assert.equal(order.status, 403);

  const refundAttempt = await api('POST', `/orders/${paidOrder.id}/cancel`, { token: support, body: { reason: 'передумал' } });
  assert.equal(refundAttempt.status, 404);
  const after = await api('GET', '/payments', { token: support });
  const stillPaid = after.body.find((p: any) => p.orderId === paidOrder.id);
  assert.equal(stillPaid.status, 'paid');
  assert.equal(stillPaid.refundedKopecks, 0);
  assert.equal(sentNotifications.length, 1);

  const buyerPayments = await api('GET', '/payments', { token: buyer });
  assert.equal(buyerPayments.status, 403);
  const managerPayments = await api('GET', '/payments', { token: await managerToken() });
  assert.equal(managerPayments.status, 403);
  const adminPayments = await api('GET', '/payments', { token: admin });
  assert.equal(adminPayments.status, 200);
});