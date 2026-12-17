import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import request from 'supertest';
import { app } from '../src/server';
import { initDb, pool } from '../src/db';

let adminToken: string;
let buyerToken: string;
let buyer2Token: string;
let productId: number;

function api() {
  return request(app);
}

async function registerAndLogin(email: string, password: string, role?: string): Promise<string> {
  await api().post('/api/auth/register').send({ email, password, role });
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
  adminToken = await registerAndLogin('admin@test.local', 'adminpass', 'admin');
  buyerToken = await registerAndLogin('buyer@test.local', 'buyerpass');
  buyer2Token = await registerAndLogin('buyer2@test.local', 'buyer2pass');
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

  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(order.status, 201);
  assert.strictEqual(order.body.status, 'pending');
  assert.strictEqual(order.body.total_cents, 499900 * 3);

  // остаток уменьшился
  const products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 7);

  // корзина очищена
  const cart = await api().get('/api/cart').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(cart.body.length, 0);

  // пустую корзину оформить нельзя
  const empty = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(empty.status, 400);
});

test('нельзя заказать больше, чем есть на складе', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 5 });
  // админ уменьшает остаток до 4, как будто кто-то уже купил
  await pool.query('UPDATE products SET stock = 4 WHERE id = $1', [productId]);

  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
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
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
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
  assert.strictEqual(paid.body.status, 'paid');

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
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
  const orderId = order.body.id;

  let products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 7);

  const cancelled = await api()
    .post(`/api/orders/${orderId}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(cancelled.status, 200);
  assert.strictEqual(cancelled.body.status, 'cancelled');

  products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 10);

  // повторная отмена невозможна
  const again = await api()
    .post(`/api/orders/${orderId}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(again.status, 409);
});

test('оплаченный заказ нельзя отменить', async () => {
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
  await api()
    .post(`/api/orders/${order.body.id}/pay`)
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ card: '4111111111111111' });

  const cancelled = await api()
    .post(`/api/orders/${order.body.id}/cancel`)
    .set('Authorization', `Bearer ${buyerToken}`);
  assert.strictEqual(cancelled.status, 409);

  const products = await api().get('/api/products');
  assert.strictEqual(products.body[0].stock, 9);
});

test('покупатель видит только свои заказы, администратор — все', async () => {
  // покупатель 1 создаёт заказ
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyerToken}`)
    .send({ product_id: productId, quantity: 1 });
  const order1 = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`);

  // покупатель 2 создаёт заказ
  await api()
    .post('/api/cart')
    .set('Authorization', `Bearer ${buyer2Token}`)
    .send({ product_id: productId, quantity: 2 });
  const order2 = await api().post('/api/orders').set('Authorization', `Bearer ${buyer2Token}`);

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
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`);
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
  assert.strictEqual(paid.body.status, 'paid');
  assert.strictEqual(paid.body.payment_method, 'paypal');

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
  const order = await api().post('/api/orders').set('Authorization', `Bearer ${buyerToken}`);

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
  assert.strictEqual(paid.body.payment_method, 'card');
});
