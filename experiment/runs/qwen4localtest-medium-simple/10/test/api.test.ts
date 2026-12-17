import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import request from 'supertest';
import { app } from '../src/server';
import { initDb, pool } from '../src/db';

let adminToken: string;
let buyerToken: string;
let buyer2Token: string;
let managerToken: string;
let supportToken: string;
let productId: number;

function api() {
  return request(app);
}

async function registerAndLogin(email: string, password: string, role?: string, region?: string): Promise<string> {
  await api().post('/api/auth/register').send({ email, password, role, region });
  const res = await api().post('/api/auth/login').send({ email, password });
  assert.strictEqual(res.status, 200);
  return res.body.token;
}

before(async () => {
  await initDb();
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  // чистим базу перед каждым тестом
  await pool.query('TRUNCATE order_items, orders, cart_items, products, users RESTART IDENTITY CASCADE');
  adminToken = await registerAndLogin('admin@test.local', 'adminpass', 'admin', 'north');
  buyerToken = await registerAndLogin('buyer@test.local', 'buyerpass', undefined, 'north');
  buyer2Token = await registerAndLogin('buyer2@test.local', 'buyer2pass', undefined, 'north');
  managerToken = await registerAndLogin('manager@test.local', 'managerpass', 'manager', 'north');
  supportToken = await registerAndLogin('support@test.local', 'supportpass', 'support', 'north');
  const product = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Keyboard', price_cents: 499900, stock: 10 });
  assert.strictEqual(product.status, 201);
  productId = product.body.id;
});

test('регистрация и вход: невалидный пароль отклоняются', async () => {
  const bad = await api().post('/api/auth/register').send({ email: 'x@test.local', password: '1' });
  assert.strictEqual(bad.status, 400);

  const dup = await api().post('/api/auth/register').send({ email: 'buyer@test.local', password: 'buyerpass' });
  assert.strictEqual(dup.status, 409);

  const wrong = await api().post('/api/auth/login').send({ email: 'buyer@test.local', password: 'wrong' });
  assert.strictEqual(wrong.status, 401);

  const ok = await api().post('/api/auth/login').send({ email: 'buyer@test.local', password: 'buyerpass' });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.body.role, 'buyer');
});

test('доступ без токена и для не-админа запрещён', async () => {
  assert.strictEqual((await api().get('/api/cart')).status, 401);
  const forbidden = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ name: 'X', price_cents: 100, stock: 1 });
  assert.strictEqual(forbidden.status, 403);
});

test('каталог товаров виден всем', async () => {
  const res = await api().get('/api/products');
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.length, 1);
  assert.strictEqual(res.body[0].price_cents, 499900);
  assert.strictEqual(res.body[0].stock, 10);
});

test('корзина: добавление, обновление, удаление', async () => {
  const add = await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 2 });
  assert.strictEqual(add.status, 200);

  const tooMuch = await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 100 });
  assert.strictEqual(tooMuch.status, 400);

  let cart = await api().get('/api/cart').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(cart.body.length, 1);
  assert.strictEqual(cart.body[0].quantity, 2);

  // обновление количества
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 3 });
  cart = await api().get('/api/cart').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(cart.body[0].quantity, 3);

  // удаление
  const del = await api()
    .delete(`/api/cart/${productId}`)
    .set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(del.status, 204);
  cart = await api().get('/api/cart').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(cart.body.length, 0);
});

test('оформление заказа списывает остатки и очищает корзину', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 3 });

  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  assert.strictEqual(order.status, 201);
  assert.strictEqual(order.body.status, 'pending');
  // 3 клавиатуры = 1499700 > 5000 RUB → скидка 10%
  assert.strictEqual(order.body.subtotal_cents, 499900 * 3);
  assert.strictEqual(order.body.discount_cents, 149970);
  assert.strictEqual(order.body.total_cents, 1349730);

  // остаток уменьшился
  const products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 7);

  // корзина очищена
  const cart = await api().get('/api/cart').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(cart.body.length, 0);

  // пустую корзину оформить нельзя
  const empty = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  assert.strictEqual(empty.status, 400);
});

test('нельзя заказать больше, чем есть на складе', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 5 });
  // админ уменьшает остаток до 4, как будто кто-то уже купил
  await pool.query('UPDATE products SET stock = 4 WHERE id = $1', [productId]);

  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  assert.strictEqual(order.status, 400);

  // заказ не создан, остаток не изменился
  const orders = await api().get('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(orders.body.length, 0);
  const products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 4);
});

test('оплата картой: заглушка шлюза успешна и отклоняет карту ...0002', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  const orderId = order.body.id;

  // карта с неверным числом цифр
  const badCard = await api()
    .post(`/api/orders/${orderId}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '1234' });
  assert.strictEqual(badCard.status, 400);

  // отклонённая карта: заказ остаётся pending
  const declined = await api()
    .post(`/api/orders/${orderId}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '5555555555550002' });
  assert.strictEqual(declined.status, 402);

  // успешная оплата
  const paid = await api()
    .post(`/api/orders/${orderId}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });
  assert.strictEqual(paid.status, 200);
  assert.strictEqual(paid.body.order_status, 'paid');

  // повторная оплата отклонена
  const again = await api()
    .post(`/api/orders/${orderId}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });
  assert.strictEqual(again.status, 409);
});

test('отмена unpaid заказа возвращает остатки на склад', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 3 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  const orderId = order.body.id;

  let products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 7);

  const cancelled = await api()
    .post(`/api/orders/${orderId}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'тестовая причина' });
  assert.strictEqual(cancelled.status, 200);
  assert.strictEqual(cancelled.body.status, 'cancelled');

  products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 10);

  // повторная отмена невозможна
  const again = await api()
    .post(`/api/orders/${orderId}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'тестовая причина' });
  assert.strictEqual(again.status, 409);
});

test('отмена unpaid заказа отправляет уведомление и не создаёт возврат', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 3 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });

  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'тестовая причина' });
  assert.strictEqual(cancelled.status, 200);
  assert.deepStrictEqual(cancelled.body.refunds, []);

  // возврат не создан
  const refunds = await pool.query('SELECT * FROM refunds WHERE order_id = $1', [order.body.id]);
  assert.strictEqual(refunds.rows.length, 0);

  // уведомление покупателю создано (заглушка отправки)
  const notes = await pool.query('SELECT user_id, message FROM notifications');
  assert.strictEqual(notes.rows.length, 1);
  assert.ok(notes.rows[0].user_id > 0);
  assert.match(notes.rows[0].message, /Заказ #\d+ отменён \(причина: тестовая причина\)$/);
});

test('покупатель видит только свои заказы, администратор — все', async () => {
  // покупатель 1 создаёт заказ
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order1 = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });

  // покупатель 2 создаёт заказ
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyer2Token}`)
    .send({ product_id: productId, quantity: 2 });
  const order2 = await api().post('/api/orders').set('Authorization', `Bearer ${buyer2Token}`).send({ address: { region: 'north' } });

  // покупатель 1 видит только свой заказ
  const list1 = await api().get('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(list1.body.length, 1);
  assert.strictEqual(list1.body[0].id, order1.body.id);

  // чужой заказ — 403
  const other = await api()
    .get(`/api/orders/${order2.body.id}`)
    .set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(other.status, 403);

  // администратор видит оба заказа
  const listAdmin = await api().get('/api/orders').set('Authorization', `Bearer ${adminToken}`);
  assert.strictEqual(listAdmin.body.length, 2);
  assert.strictEqual(listAdmin.body[0].email, 'buyer@test.local');
  assert.strictEqual(listAdmin.body[1].email, 'buyer2@test.local');

  // детали заказа с позициями
  const detail = await api()
    .get(`/api/orders/${order1.body.id}`)
    .set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(detail.status, 200);
  assert.strictEqual(detail.body.items.length, 1);
  assert.strictEqual(detail.body.items[0].name, 'Keyboard');
  assert.strictEqual(detail.body.items[0].price_cents, 499900);
  assert.strictEqual(detail.body.items[0].quantity, 1);
});
test('оплата через PayPal: свой endpoint, выбор покупателем', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 2 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  const orderId = order.body.id;

  // без paypal_email — 400
  const noEmail = await api()
    .post(`/api/orders/${orderId}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({});
  assert.strictEqual(noEmail.status, 400);

  // отклонённый PayPal-платёж: заказ остаётся pending
  const declined = await api()
    .post(`/api/orders/${orderId}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ paypal_email: 'decline@paypal.test' });
  assert.strictEqual(declined.status, 402);

  // успешная оплата через PayPal
  const paid = await api()
    .post(`/api/orders/${orderId}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ paypal_email: 'buyer@paypal.test' });
  assert.strictEqual(paid.status, 200);
  assert.strictEqual(paid.body.order_status, 'paid');
  assert.strictEqual(paid.body.method, 'paypal');

  // повторная оплата (уже любым способом) отклонена
  const again = await api()
    .post(`/api/orders/${orderId}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ paypal_email: 'buyer@paypal.test' });
  assert.strictEqual(again.status, 409);
});

test('карта и PayPal — разные способы оплаты одного заказа', async () => {
  // покупатель сначала пробует карту (она отклоняется), потом платит картой успешно
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });

  const declined = await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '5555555555550002' });
  assert.strictEqual(declined.status, 402);

  // paypal endpoint не принимает карточные данные
  const wrongApi = await api()
    .post(`/api/orders/${order.body.id}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });
  assert.strictEqual(wrongApi.status, 400);

  // оплата картой — фиксируется способ card
  const paid = await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });
  assert.strictEqual(paid.body.method, 'card');
});

test('отмена оплаченного заказа: возврат через того же провайдера, остатки и уведомление', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 2 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });

  let products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 8);

  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'тестовая причина' });
  assert.strictEqual(cancelled.status, 200);
  assert.strictEqual(cancelled.body.status, 'cancelled');
  assert.deepStrictEqual(cancelled.body.refunds, [
    { status: 'refunded', currency: 'RUB', method: 'card', amount_cents: 899820, reason: 'тестовая причина' },
  ]);

  // возврат записан с тем же провайдером и суммой
  const refunds = await pool.query('SELECT * FROM refunds WHERE order_id = $1', [order.body.id]);
  assert.strictEqual(refunds.rows.length, 1);
  assert.strictEqual(refunds.rows[0].method, 'card');
  // сумма после скидки: 999800 - 10% = 899820
  assert.strictEqual(refunds.rows[0].amount_cents, 899820);
  assert.strictEqual(refunds.rows[0].reason, 'тестовая причина');

  // остатки вернулись на склад
  products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 10);

  // уведомление покупателю отправлено (заглушка)
  const notes = await pool.query('SELECT message FROM notifications WHERE user_id = $1', [
    (await pool.query("SELECT id FROM users WHERE email = 'buyer@test.local'")).rows[0].id,
  ]);
  assert.strictEqual(notes.rows.length, 1);
  assert.match(notes.rows[0].message, /возвращено платежей: 1 на сумму 899820 RUB/);
});

test('отмена заказа, оплаченного через PayPal, делает возврат через PayPal', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  await api()
    .post(`/api/orders/${order.body.id}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ paypal_email: 'buyer@paypal.test' });

  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'тестовая причина' });
  assert.strictEqual(cancelled.status, 200);

  const refunds = await pool.query('SELECT * FROM refunds WHERE order_id = $1', [order.body.id]);
  assert.strictEqual(refunds.rows.length, 1);
  assert.strictEqual(refunds.rows[0].method, 'paypal');
});

test('доставленный заказ отменить нельзя; статус выставляет админ', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });

  // покупатель не может выставить статус «доставлен»
  const buyerDeliver = await api()
    .post(`/api/orders/${order.body.id}/deliver`)
    .set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(buyerDeliver.status, 403);

  // админ доставляет заказ
  const delivered = await api()
    .post(`/api/orders/${order.body.id}/deliver`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.strictEqual(delivered.status, 200);
  assert.strictEqual(delivered.body.status, 'delivered');

  // повторная доставка невозможна
  const again = await api()
    .post(`/api/orders/${order.body.id}/deliver`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.strictEqual(again.status, 409);

  // доставленный заказ отменить нельзя
  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'тестовая причина' });
  assert.strictEqual(cancelled.status, 409);

  // остатки не вернулись
  const products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 9);
});

test('нельзя отметить доставленным неоплаченный заказ', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });

  const delivered = await api()
    .post(`/api/orders/${order.body.id}/deliver`)
    .set('Authorization', `Bearer ${adminToken}`);
  assert.strictEqual(delivered.status, 409);
});

test('мультивалютность: валюта товара, запрет смешивания в заказе', async () => {
  // невалидная валюта отклоняется
  const bad = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Bad', price_cents: 100, stock: 1, currency: 'GBP' });
  assert.strictEqual(bad.status, 400);

  // товар в USD
  const usd = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Mouse', price_cents: 2999, stock: 5, currency: 'USD' });
  assert.strictEqual(usd.status, 201);
  assert.strictEqual(usd.body.currency, 'USD');

  // товар по умолчанию — RUB
  const products = await api().get('/api/products');
  const keyboard = products.body.find((p: any) => p.name === 'Keyboard');
  assert.strictEqual(keyboard.currency, 'RUB');

  // корзина содержит валюту
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: usd.body.id, quantity: 1 });
  const cart = await api().get('/api/cart').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(cart.body[0].currency, 'USD');

  // смешивать RUB и USD в одном заказе нельзя
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const mixed = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  assert.strictEqual(mixed.status, 400);
  assert.match(mixed.body.error, /currencies/);

  // корзина не очищена после неудачи; убираем RUB-товар и заказываем только USD
  await api()
    .delete(`/api/cart/${productId}`)
    .set('Authorization', `Bearer ${buyerToken}`);
  const usdOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  assert.strictEqual(usdOrder.status, 201);
  assert.strictEqual(usdOrder.body.currency, 'USD');
  assert.strictEqual(usdOrder.body.total_cents, 2999);
});

test('платёж и возврат проходят в валюте заказа', async () => {
  const eur = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Headphones', price_cents: 9900, stock: 3, currency: 'EUR' });

  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: eur.body.id, quantity: 2 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  assert.strictEqual(order.body.currency, 'EUR');

  // платёж через PayPal в валюте заказа
  const paid = await api()
    .post(`/api/orders/${order.body.id}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ paypal_email: 'buyer@paypal.test' });
  assert.strictEqual(paid.status, 200);
  assert.strictEqual(paid.body.currency, 'EUR');

  // возврат в валюте заказа
  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'тестовая причина' });
  assert.strictEqual(cancelled.status, 200);
  assert.deepStrictEqual(cancelled.body.refunds, [
    { status: 'refunded', currency: 'EUR', method: 'paypal', amount_cents: 17820, reason: 'тестовая причина' },
  ]);

  const refunds = await pool.query('SELECT * FROM refunds WHERE order_id = $1', [order.body.id]);
  assert.strictEqual(refunds.rows.length, 1);
  assert.strictEqual(refunds.rows[0].currency, 'EUR');
  // сумма после скидки: 19800 - 10% = 17820
  assert.strictEqual(refunds.rows[0].amount_cents, 17820);
});

test('менеджер видит все заказы, покупатель — только свои', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order1 = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });

  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyer2Token}`)
    .send({ product_id: productId, quantity: 1 });
  const order2 = await api().post('/api/orders').set('Authorization', `Bearer ${buyer2Token}`).send({ address: { region: 'north' } });

  const listBuyer = await api().get('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(listBuyer.body.length, 1);
  assert.strictEqual(listBuyer.body[0].id, order1.body.id);

  const listManager = await api().get('/api/orders').set('Authorization', `Bearer ${managerToken}`);
  assert.strictEqual(listManager.body.length, 2);

  // менеджер видит детали чужого заказа
  const detail = await api()
    .get(`/api/orders/${order2.body.id}`)
    .set('Authorization', `Bearer ${managerToken}`);
  assert.strictEqual(detail.status, 200);
});

test('администратор и менеджер своего региона могут отменить заказ', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 2 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });

  // админ отменяет чужой оплаченный заказ
  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ reason: 'тестовая причина' });
  assert.strictEqual(cancelled.status, 200);
  assert.strictEqual(cancelled.body.status, 'cancelled');

  // менеджер того же региона тоже может отменить
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyer2Token}`)
    .send({ product_id: productId, quantity: 1 });
  const order2 = await api().post('/api/orders').set('Authorization', `Bearer ${buyer2Token}`).send({ address: { region: 'north' } });
  const managerCancel = await api()
    .post(`/api/orders/${order2.body.id}/cancel`)
    .set('Authorization', `Bearer ${managerToken}`)
    .send({ reason: 'тестовая причина' });
  assert.strictEqual(managerCancel.status, 200);
});

test('поддержка видит платежи, но не может делать возврат', async () => {
  // создаём оплаченный заказ
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });

  // поддержка видит платежи
  const payments = await api().get('/api/payments').set('Authorization', `Bearer ${supportToken}`);
  assert.strictEqual(payments.status, 200);
  assert.strictEqual(payments.body.length, 1);
  assert.strictEqual(payments.body[0].order_id, order.body.id);
  assert.strictEqual(payments.body[0].email, 'buyer@test.local');
  assert.strictEqual(payments.body[0].method, 'card');
  assert.strictEqual(payments.body[0].currency, 'RUB');

  // покупатель и менеджер платежи не видят
  assert.strictEqual(
    (await api().get('/api/payments').set('Authorization', `Bearer ${buyerToken}`)).status,
    403
  );
  assert.strictEqual(
    (await api().get('/api/payments').set('Authorization', `Bearer ${managerToken}`)).status,
    403
  );
  // админ видит
  assert.strictEqual(
    (await api().get('/api/payments').set('Authorization', `Bearer ${adminToken}`)).status,
    200
  );

  // поддержка не может отменить чужой оплаченный заказ (то есть сделать возврат)
  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${supportToken}`)
    .send({ reason: 'тестовая причина' });
  assert.strictEqual(cancelled.status, 403);

  // возврат не создан, заказ остался оплачен
  const refunds = await pool.query('SELECT * FROM refunds WHERE order_id = $1', [order.body.id]);
  assert.strictEqual(refunds.rows.length, 0);
});

test('нельзя оплатить заказ меньше минимальной суммы (100 RUB / 2 USD / 2 EUR)', async () => {
  // дешёвый товар в RUB: 50 рублей < 100
  const cheapRub = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Cheap RUB', price_cents: 5000, stock: 5 });
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: cheapRub.body.id, quantity: 1 });
  const rubOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });

  const rubPaid = await api()
    .post(`/api/orders/${rubOrder.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });
  assert.strictEqual(rubPaid.status, 400);
  assert.match(rubPaid.body.error, /minimum payment/);

  // PayPal тоже отклоняет
  const rubPaypal = await api()
    .post(`/api/orders/${rubOrder.body.id}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ paypal_email: 'buyer@paypal.test' });
  assert.strictEqual(rubPaypal.status, 400);

  // заказ ровно 100 рублей — можно оплатить
  const exactRub = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Exact RUB', price_cents: 10000, stock: 5 });
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: exactRub.body.id, quantity: 1 });
  const exactOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  const exactPaid = await api()
    .post(`/api/orders/${exactOrder.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });
  assert.strictEqual(exactPaid.status, 200);

  // USD: 1 доллар < 2 USD — нельзя; 2 USD — можно
  const cheapUsd = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Cheap USD', price_cents: 100, stock: 5, currency: 'USD' });
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: cheapUsd.body.id, quantity: 1 });
  const usdOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  const usdPaid = await api()
    .post(`/api/orders/${usdOrder.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });
  assert.strictEqual(usdPaid.status, 400);

  const okUsd = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Exact USD', price_cents: 200, stock: 5, currency: 'USD' });
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: okUsd.body.id, quantity: 1 });
  const okOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  const okPaid = await api()
    .post(`/api/orders/${okOrder.body.id}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ paypal_email: 'buyer@paypal.test' });
  assert.strictEqual(okPaid.status, 200);
});

test('после начала сборки заказ нельзя отменить (ни оплаченный, ни неоплаченный)', async () => {
  // неоплаченный заказ: сборку выставляет менеджер
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const pendingOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });

  // покупатель не может начать сборку
  const buyerStart = await api()
    .post(`/api/orders/${pendingOrder.body.id}/start-assembly`)
    .set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(buyerStart.status, 403);

  // поддержка тоже не может
  const supportStart = await api()
    .post(`/api/orders/${pendingOrder.body.id}/start-assembly`)
    .set('Authorization', `Bearer ${supportToken}`);
  assert.strictEqual(supportStart.status, 403);

  const started = await api()
    .post(`/api/orders/${pendingOrder.body.id}/start-assembly`)
    .set('Authorization', `Bearer ${managerToken}`);
  assert.strictEqual(started.status, 200);
  assert.strictEqual(started.body.assembly_started, true);

  // повторный запуск невозможен
  const again = await api()
    .post(`/api/orders/${pendingOrder.body.id}/start-assembly`)
    .set('Authorization', `Bearer ${managerToken}`);
  assert.strictEqual(again.status, 409);

  // неоплаченный заказ после начала сборки отменить нельзя
  const cancelPending = await api()
    .post(`/api/orders/${pendingOrder.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'передумал' });
  assert.strictEqual(cancelPending.status, 409);

  // оплаченный заказ после начала сборки отменить нельзя (даже админу)
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyer2Token}`)
    .send({ product_id: productId, quantity: 1 });
  const paidOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyer2Token}`).send({ address: { region: 'north' } });
  await api()
    .post(`/api/orders/${paidOrder.body.id}/pay`)
    .set('Authorization', `Bearer ${buyer2Token}`)
    .send({ card: '4111111111111111' });
  await api()
    .post(`/api/orders/${paidOrder.body.id}/start-assembly`)
    .set('Authorization', `Bearer ${managerToken}`);

  const cancelPaid = await api()
    .post(`/api/orders/${paidOrder.body.id}/cancel`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ reason: 'любая причина' });
  assert.strictEqual(cancelPaid.status, 409);
  assert.match(cancelPaid.body.error, /assembly/);
});

test('отмена без причины отклоняется, причина попадает в возврат и уведомление', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });

  // без причины — 400
  const noReason = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(noReason.status, 400);

  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'нет нужного товара на складе' });
  assert.strictEqual(cancelled.status, 200);
  assert.deepStrictEqual(cancelled.body.refunds, [
    {
      status: 'refunded',
      currency: 'RUB',
      method: 'card',
      amount_cents: 499900,
      reason: 'нет нужного товара на складе',
    },
  ]);

  const refunds = await pool.query('SELECT reason FROM refunds WHERE order_id = $1', [order.body.id]);
  assert.strictEqual(refunds.rows[0].reason, 'нет нужного товара на складе');

  const notes = await pool.query('SELECT message FROM notifications ORDER BY id DESC LIMIT 1');
  assert.match(notes.rows[0].message, /причина: нет нужного товара на складе/);
});

test('скидки: 10% для суммы больше 5000 RUB, 20% по промокоду SALE20, большая из двух', async () => {
  // заказ меньше 5000 RUB без промокода — без скидки
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const small = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  assert.strictEqual(small.body.subtotal_cents, 499900);
  assert.strictEqual(small.body.discount_cents, 0);
  assert.strictEqual(small.body.total_cents, 499900);

  // заказ больше 5000 RUB — скидка 10%
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 2 });
  const big = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  assert.strictEqual(big.body.subtotal_cents, 999800);
  assert.strictEqual(big.body.discount_cents, 99980);
  assert.strictEqual(big.body.total_cents, 899820);

  // SALE20 на большом заказе — 20% больше 10%, применяется большая
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 2 });
  const bigPromo = await api()
    .post('/api/orders')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ address: { region: 'north' }, promo_code: 'SALE20' });
  assert.strictEqual(bigPromo.body.discount_cents, 199960);
  assert.strictEqual(bigPromo.body.total_cents, 799840);
  assert.strictEqual(bigPromo.body.promo_code, 'SALE20');

  // SALE20 на маленьком заказе — 20%
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const smallPromo = await api()
    .post('/api/orders')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ address: { region: 'north' }, promo_code: 'SALE20' });
  assert.strictEqual(smallPromo.body.discount_cents, 99980);
  assert.strictEqual(smallPromo.body.total_cents, 399920);

  // неизвестный промокод игнорируется
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 2 });
  const unknownPromo = await api()
    .post('/api/orders')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ address: { region: 'north' }, promo_code: 'FAKE50' });
  assert.strictEqual(unknownPromo.body.discount_cents, 99980); // только 10%
  assert.strictEqual(unknownPromo.body.promo_code, 'FAKE50');
});

test('оплата, возврат и минимальная сумма работают с суммой после скидки', async () => {
  // товар за 120 RUB + SALE20 → 96 RUB < минимума 100 RUB → оплата отклоняется
  const cheap = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Cheap after discount', price_cents: 12000, stock: 5 });
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: cheap.body.id, quantity: 1 });
  const order = await api()
    .post('/api/orders')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ address: { region: 'north' }, promo_code: 'SALE20' });
  assert.strictEqual(order.body.total_cents, 9600);

  const paid = await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });
  assert.strictEqual(paid.status, 400);
  assert.match(paid.body.error, /minimum payment/);

  // заказ, который после скидки выше минимума, оплачивается, возврат — на сумму после скидки
  const ok = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Ok after discount', price_cents: 15000, stock: 5 });
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: ok.body.id, quantity: 1 });
  const okOrder = await api()
    .post('/api/orders')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ address: { region: 'north' }, promo_code: 'SALE20' });
  assert.strictEqual(okOrder.body.total_cents, 12000); // 15000 - 20%

  const okPaid = await api()
    .post(`/api/orders/${okOrder.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });
  assert.strictEqual(okPaid.status, 200);

  const cancelled = await api()
    .post(`/api/orders/${okOrder.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'тест скидки' });
  assert.strictEqual(cancelled.status, 200);
  const refunds = await pool.query('SELECT amount_cents FROM refunds WHERE order_id = $1', [okOrder.body.id]);
  assert.strictEqual(refunds.rows[0].amount_cents, 12000);
});

test('оплата частями разными способами; переплата запрещена; отмена возвращает все платежи', async () => {
  // заказ: 2 клавиатуры = 999800, скидка 10% → 899820
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 2 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  assert.strictEqual(order.body.total_cents, 899820);

  // первый платёж — картой, часть суммы
  const part1 = await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111', amount_cents: 500000 });
  assert.strictEqual(part1.status, 200);
  assert.strictEqual(part1.body.order_status, 'pending');
  assert.strictEqual(part1.body.paid_total, 500000);

  // второй платёж — PayPal, остаток
  const part2 = await api()
    .post(`/api/orders/${order.body.id}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ paypal_email: 'buyer@paypal.test', amount_cents: 399820 });
  assert.strictEqual(part2.status, 200);
  assert.strictEqual(part2.body.order_status, 'paid');
  assert.strictEqual(part2.body.paid_total, 899820);

  // в таблице платежей два успешных платежа разными способами
  const payments = await pool.query('SELECT method, amount_cents FROM payments WHERE order_id = $1 ORDER BY id', [
    order.body.id,
  ]);
  assert.strictEqual(payments.rows.length, 2);
  assert.strictEqual(payments.rows[0].method, 'card');
  assert.strictEqual(payments.rows[1].method, 'paypal');

  // переплата запрещена: заказ уже оплачен
  const overpaid = await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111', amount_cents: 1 });
  assert.strictEqual(overpaid.status, 409);

  // отмена возвращает все успешные платежи
  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'частями не оплатил' });
  assert.strictEqual(cancelled.status, 200);
  assert.deepStrictEqual(cancelled.body.refunds, [
    { status: 'refunded', currency: 'RUB', method: 'card', amount_cents: 500000, reason: 'частями не оплатил' },
    { status: 'refunded', currency: 'RUB', method: 'paypal', amount_cents: 399820, reason: 'частями не оплатил' },
  ]);

  const refundRows = await pool.query('SELECT method, amount_cents FROM refunds WHERE order_id = $1 ORDER BY id', [
    order.body.id,
  ]);
  assert.strictEqual(refundRows.rows.length, 2);
  assert.strictEqual(refundRows.rows[0].amount_cents + refundRows.rows[1].amount_cents, 899820);
});

test('частичная оплата с превышением остатка отклоняется', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  // заказ 499900, пробуем заплатить больше
  const over = await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111', amount_cents: 500000 });
  assert.strictEqual(over.status, 400);
  assert.match(over.body.error, /overpayment/);

  // некорректная сумма
  const bad = await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111', amount_cents: -5 });
  assert.strictEqual(bad.status, 400);

  // частичная оплата + отмена unpaid-остатка: возвращаются только успешные платежи
  const part = await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111', amount_cents: 100000 });
  assert.strictEqual(part.body.order_status, 'pending');
  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ reason: 'тест частичной' });
  assert.deepStrictEqual(cancelled.body.refunds, [
    { status: 'refunded', currency: 'RUB', method: 'card', amount_cents: 100000, reason: 'тест частичной' },
  ]);
});

test('регион доставки берётся из адреса при оформлении; без адреса заказ не создать', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });

  const noAddress = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(noAddress.status, 400);
  assert.match(noAddress.body.error, /address/);

  const noRegion = await api()
    .post('/api/orders')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ address: { city: 'Москва' } });
  assert.strictEqual(noRegion.status, 400);

  const order = await api()
    .post('/api/orders')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ address: { region: 'south', city: 'Казань', street: 'Ленина, 1' } });
  assert.strictEqual(order.status, 201);
  assert.strictEqual(order.body.delivery_region, 'south');
});

test('менеджер и админ видят и отменяют только заказы своего региона', async () => {
  const southManagerToken = await registerAndLogin('manager-south@test.local', 'pass1234', 'manager', 'south');

  // заказ в северном регионе
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const northOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });

  // заказ в южном регионе
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyer2Token}`)
    .send({ product_id: productId, quantity: 1 });
  const southOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyer2Token}`).send({ address: { region: 'south' } });

  // северный менеджер видит только северный заказ
  const northList = await api().get('/api/orders').set('Authorization', `Bearer ${managerToken}`);
  assert.strictEqual(northList.body.length, 1);
  assert.strictEqual(northList.body[0].id, northOrder.body.id);

  // южный менеджер видит только южный заказ
  const southList = await api().get('/api/orders').set('Authorization', `Bearer ${southManagerToken}`);
  assert.strictEqual(southList.body.length, 1);
  assert.strictEqual(southList.body[0].id, southOrder.body.id);

  // Details чужого региона — 403
  const forbiddenDetail = await api()
    .get(`/api/orders/${southOrder.body.id}`)
    .set('Authorization', `Bearer ${managerToken}`);
  assert.strictEqual(forbiddenDetail.status, 403);

  // северный менеджер не может отменить южный заказ
  const cancelSouth = await api()
    .post(`/api/orders/${southOrder.body.id}/cancel`)
    .set('Authorization', `Bearer ${managerToken}`)
    .send({ reason: 'тест регионов' });
  assert.strictEqual(cancelSouth.status, 403);

  // южный менеджер отменяет свой южный заказ — можно
  const cancelOwn = await api()
    .post(`/api/orders/${southOrder.body.id}/cancel`)
    .set('Authorization', `Bearer ${southManagerToken}`)
    .send({ reason: 'тест регионов' });
  assert.strictEqual(cancelOwn.status, 200);

  // админ своего региона видит северный заказ
  const adminList = await api().get('/api/orders').set('Authorization', `Bearer ${adminToken}`);
  assert.ok(adminList.body.some((o: any) => o.id === northOrder.body.id));
  assert.ok(!adminList.body.some((o: any) => o.id === southOrder.body.id));
});

test('покупатель видит свои заказы вне зависимости от региона', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const northOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });

  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const southOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'south' } });

  const list = await api().get('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(list.body.length, 2);
  assert.ok(list.body.some((o: any) => o.id === northOrder.body.id));
  assert.ok(list.body.some((o: any) => o.id === southOrder.body.id));
});

test('поддержка видит платежи только по заказам своего региона', async () => {
  const southSupportToken = await registerAndLogin('support-south@test.local', 'pass1234', 'support', 'south');

  // оплаченный заказ в северном регионе
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });

  // северная поддержка видит платёж
  const northPayments = await api().get('/api/payments').set('Authorization', `Bearer ${supportToken}`);
  assert.strictEqual(northPayments.body.length, 1);
  assert.strictEqual(northPayments.body[0].order_id, order.body.id);

  // южная поддержка не видит
  const southPayments = await api().get('/api/payments').set('Authorization', `Bearer ${southSupportToken}`);
  assert.strictEqual(southPayments.body.length, 0);

  // админ северного региона видит, южный — нет
  const adminPayments = await api().get('/api/payments').set('Authorization', `Bearer ${adminToken}`);
  assert.strictEqual(adminPayments.body.length, 1);
});

test('частичный возврат за позиции с учётом скидки, позиции возвращаются на склад', async () => {
  const mouse = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Mouse RUB', price_cents: 100000, stock: 5 });

  // заказ: клавиатура + мышь = 599900 > 5000 RUB → скидка 10%, итог 539910
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: mouse.body.id, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  assert.strictEqual(order.body.subtotal_cents, 599900);
  assert.strictEqual(order.body.total_cents, 539910);

  await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });

  let products = await api().get('/api/products');
  const kbBefore = products.body.find((p: any) => p.id === productId).stock;
  assert.strictEqual(kbBefore, 9);

  // возврат клавиатуры: 499900 с учётом скидки 10% = 449910
  const refund1 = await api()
    .post(`/api/orders/${order.body.id}/refund`)
    .set('Authorization', `Bearer ${managerToken}`)
    .send({ items: [{ product_id: productId, quantity: 1 }], reason: 'бракованная' });
  assert.strictEqual(refund1.status, 200);
  assert.strictEqual(refund1.body.amount_cents, 449910);
  assert.strictEqual(refund1.body.currency, 'RUB');

  // заказ не отменён
  const detail = await api()
    .get(`/api/orders/${order.body.id}`)
    .set('Authorization', `Bearer ${managerToken}`);
  assert.strictEqual(detail.body.status, 'paid');

  // клавиатура вернулась на склад
  products = await api().get('/api/products');
  assert.strictEqual(products.body.find((p: any) => p.id === productId).stock, 10);

  // возврат мыши: 100000 с учётом скидки = 90000
  const refund2 = await api()
    .post(`/api/orders/${order.body.id}/refund`)
    .set('Authorization', `Bearer ${managerToken}`)
    .send({ items: [{ product_id: mouse.body.id, quantity: 1 }], reason: 'не подошла' });
  assert.strictEqual(refund2.body.amount_cents, 90000);

  // в сумме два возврата = оплаченная сумма
  const refundRows = await pool.query('SELECT amount_cents, reason FROM refunds WHERE order_id = $1 ORDER BY id', [
    order.body.id,
  ]);
  assert.strictEqual(refundRows.rows.length, 2);
  assert.strictEqual(refundRows.rows[0].amount_cents + refundRows.rows[1].amount_cents, 539910);
  assert.strictEqual(refundRows.rows[0].reason, 'бракованная');

  // повторный возврат той же позиции невозможен
  const again = await api()
    .post(`/api/orders/${order.body.id}/refund`)
    .set('Authorization', `Bearer ${managerToken}`)
    .send({ items: [{ product_id: productId, quantity: 1 }] });
  assert.strictEqual(again.status, 400);
});

test('возврат распределяется по нескольким платежам заказа', async () => {
  // заказ 2 клавиатуры = 999800, скидка 10% → 899820
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 2 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });
  await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111', amount_cents: 500000 });
  await api()
    .post(`/api/orders/${order.body.id}/paypal`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ paypal_email: 'buyer@paypal.test', amount_cents: 399820 });

  // первый возврат 1 клавиатуры = 449910 — полностью из первого платежа (карта)
  const refund1 = await api()
    .post(`/api/orders/${order.body.id}/refund`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ items: [{ product_id: productId, quantity: 1 }] });
  assert.strictEqual(refund1.body.amount_cents, 449910);
  assert.strictEqual(refund1.body.allocations.length, 1);
  assert.strictEqual(refund1.body.allocations[0].method, 'card');
  assert.strictEqual(refund1.body.allocations[0].amount_cents, 449910);

  // второй возврат — распределяется между картой (остаток 50090) и PayPal (399820)
  const refund2 = await api()
    .post(`/api/orders/${order.body.id}/refund`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ items: [{ product_id: productId, quantity: 1 }] });
  assert.strictEqual(refund2.body.amount_cents, 449910);
  const allocSum = refund2.body.allocations.reduce((s: number, a: any) => s + a.amount_cents, 0);
  assert.strictEqual(allocSum, 449910);
  const methods = refund2.body.allocations.map((a: any) => a.method);
  assert.ok(methods.includes('card'));
  assert.ok(methods.includes('paypal'));

  // третий возврат невозможен: позиции закончились
  const refund3 = await api()
    .post(`/api/orders/${order.body.id}/refund`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ items: [{ product_id: productId, quantity: 1 }] });
  assert.strictEqual(refund3.status, 400);

  // в refunds по заказу две записи
  const refundRows = await pool.query('SELECT amount_cents FROM refunds WHERE order_id = $1', [order.body.id]);
  assert.strictEqual(refundRows.rows.length, 2);
  assert.strictEqual(refundRows.rows[0].amount_cents + refundRows.rows[1].amount_cents, 899820);
});

test('права на частичный возврат: только менеджер/админ своего региона, заказ должен быть оплачен', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const unpaidOrder = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`).send({ address: { region: 'north' } });

  // неоплаченный заказ — 409
  const unpaidRefund = await api()
    .post(`/api/orders/${unpaidOrder.body.id}/refund`)
    .set('Authorization', `Bearer ${managerToken}`)
    .send({ items: [{ product_id: productId, quantity: 1 }] });
  assert.strictEqual(unpaidRefund.status, 409);

  // оплачиваем
  await api()
    .post(`/api/orders/${unpaidOrder.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });

  // покупатель — 403
  const buyerRefund = await api()
    .post(`/api/orders/${unpaidOrder.body.id}/refund`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ items: [{ product_id: productId, quantity: 1 }] });
  assert.strictEqual(buyerRefund.status, 403);

  // поддержка — 403
  const supportRefund = await api()
    .post(`/api/orders/${unpaidOrder.body.id}/refund`)
    .set('Authorization', `Bearer ${supportToken}`)
    .send({ items: [{ product_id: productId, quantity: 1 }] });
  assert.strictEqual(supportRefund.status, 403);

  // менеджер чужого региона — 403
  const southManagerToken = await registerAndLogin('manager-south2@test.local', 'pass1234', 'manager', 'south');
  const southRefund = await api()
    .post(`/api/orders/${unpaidOrder.body.id}/refund`)
    .set('Authorization', `Bearer ${southManagerToken}`)
    .send({ items: [{ product_id: productId, quantity: 1 }] });
  assert.strictEqual(southRefund.status, 403);

  // пустой список позиций — 400; товара, нет в заказе — 400
  const emptyItems = await api()
    .post(`/api/orders/${unpaidOrder.body.id}/refund`)
    .set('Authorization', `Bearer ${managerToken}`)
    .send({ items: [] });
  assert.strictEqual(emptyItems.status, 400);
  const otherProduct = await api()
    .post('/api/products')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ name: 'Other', price_cents: 1000, stock: 1 });
  const wrongProduct = await api()
    .post(`/api/orders/${unpaidOrder.body.id}/refund`)
    .set('Authorization', `Bearer ${managerToken}`)
    .send({ items: [{ product_id: otherProduct.body.id, quantity: 1 }] });
  assert.strictEqual(wrongProduct.status, 400);

  // менеджер своего региона — успех
  const ok = await api()
    .post(`/api/orders/${unpaidOrder.body.id}/refund`)
    .set('Authorization', `Bearer ${managerToken}`)
    .send({ items: [{ product_id: productId, quantity: 1 }], reason: 'возврат покупателя' });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.body.amount_cents, 499900);
});