import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Container } from '../../src/bootstrap/container';
import {
  ADMIN,
  type Client,
  DECLINED_CARD,
  login,
  registerCustomer,
  resetData,
  startTestApp,
  VALID_CARD,
} from './helpers';

let container: Container;

beforeAll(async () => {
  container = await startTestApp();
});

afterAll(async () => {
  await container.close();
});

beforeEach(async () => {
  await resetData(container);
});

async function createProduct(admin: Client, name: string, priceKopecks: number, stock: number): Promise<string> {
  const res = await admin.post('/products', { name, priceKopecks, stock });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function stockOf(productId: string): Promise<number> {
  const res = await request(container.app).get(`/products/${productId}`);
  return res.body.stock as number;
}

describe('users: registration, login, roles', () => {
  it('registers a customer and logs in', async () => {
    const reg = await request(container.app)
      .post('/auth/register')
      .send({ email: 'Buyer@Example.com', password: 'secret-pass', name: 'Buyer' });
    expect(reg.status).toBe(201);
    expect(reg.body).toMatchObject({ email: 'buyer@example.com', role: 'customer', name: 'Buyer' });
    expect(reg.body).not.toHaveProperty('passwordHash');

    const loginRes = await request(container.app).post('/auth/login').send({ email: 'buyer@example.com', password: 'secret-pass' });
    expect(loginRes.status).toBe(200);
    expect(typeof loginRes.body.token).toBe('string');

    const me = await request(container.app).get('/auth/me').set('Authorization', `Bearer ${loginRes.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.email).toBe('buyer@example.com');
  });

  it('rejects duplicate email, weak password and wrong credentials', async () => {
    await registerCustomer(container, 'dup@example.com');
    const dup = await request(container.app).post('/auth/register').send({ email: 'DUP@example.com', password: 'another-pass' });
    expect(dup.status).toBe(409);

    const weak = await request(container.app).post('/auth/register').send({ email: 'weak@example.com', password: '123' });
    expect(weak.status).toBe(400);

    const wrong = await request(container.app).post('/auth/login').send({ email: 'dup@example.com', password: 'wrong-password' });
    expect(wrong.status).toBe(401);
  });

  it('requires a valid token for protected routes', async () => {
    expect((await request(container.app).get('/orders')).status).toBe(401);
    expect((await request(container.app).get('/orders').set('Authorization', 'Bearer garbage')).status).toBe(401);
  });

  it('seeds an administrator with admin role', async () => {
    const admin = await login(container, ADMIN.email, ADMIN.password);
    const me = await admin.get('/auth/me');
    expect(me.body.role).toBe('admin');
  });
});

describe('catalog', () => {
  it('lets admin create and update products; prices are integer kopecks', async () => {
    const admin = await login(container, ADMIN.email, ADMIN.password);
    const id = await createProduct(admin, 'Ноутбук', 8_999_900, 5);

    const list = await request(container.app).get('/products');
    expect(list.status).toBe(200);
    expect(list.body).toEqual([expect.objectContaining({ id, name: 'Ноутбук', priceKopecks: 8_999_900, stock: 5 })]);

    const upd = await admin.patch(`/products/${id}`, { priceKopecks: 7_999_900, stock: 7 });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ priceKopecks: 7_999_900, stock: 7 });

    expect((await admin.post('/products', { name: 'X', priceKopecks: 10.5, stock: 1 })).status).toBe(400);
    expect((await admin.post('/products', { name: 'X', priceKopecks: 100, stock: -1 })).status).toBe(400);
  });

  it('forbids customers from managing the catalog', async () => {
    const buyer = await registerCustomer(container, 'buyer@example.com');
    expect((await buyer.post('/products', { name: 'Hack', priceKopecks: 1, stock: 1 })).status).toBe(403);
  });

  it('returns 404 for unknown product', async () => {
    expect((await request(container.app).get('/products/00000000-0000-0000-0000-000000000000')).status).toBe(404);
    expect((await request(container.app).get('/products/not-a-uuid')).status).toBe(404);
  });
});

describe('cart and orders', () => {
  let admin: Client;
  let buyer: Client;
  let phone: string;
  let cover: string;

  beforeEach(async () => {
    admin = await login(container, ADMIN.email, ADMIN.password);
    buyer = await registerCustomer(container, 'buyer@example.com');
    phone = await createProduct(admin, 'Телефон', 2_999_999, 5);
    cover = await createProduct(admin, 'Чехол', 99_950, 10);
  });

  it('manages the cart', async () => {
    let cart = await buyer.post('/cart/items', { productId: phone, quantity: 1 });
    expect(cart.status).toBe(200);
    await buyer.post('/cart/items', { productId: phone, quantity: 1 });
    cart = await buyer.post('/cart/items', { productId: cover, quantity: 3 });
    expect(cart.body.items).toHaveLength(2);
    expect(cart.body.totalKopecks).toBe(2 * 2_999_999 + 3 * 99_950);

    cart = await buyer.put(`/cart/items/${cover}`, { quantity: 1 });
    expect(cart.body.totalKopecks).toBe(2 * 2_999_999 + 99_950);

    cart = await buyer.delete(`/cart/items/${phone}`);
    expect(cart.body.items).toEqual([expect.objectContaining({ productId: cover, quantity: 1 })]);

    expect((await buyer.post('/cart/items', { productId: phone, quantity: 0 })).status).toBe(400);
    expect((await buyer.post('/cart/items', { productId: phone, quantity: 6 })).status).toBe(409);
    expect((await buyer.post('/cart/items', { productId: '00000000-0000-0000-0000-000000000000', quantity: 1 })).status).toBe(404);

    cart = await buyer.delete('/cart');
    expect(cart.body).toEqual({ items: [], currency: null, totalKopecks: 0, mixedCurrencies: false });
  });

  it('places an order from the cart, decrements stock and empties the cart', async () => {
    await buyer.post('/cart/items', { productId: phone, quantity: 2 });
    await buyer.post('/cart/items', { productId: cover, quantity: 3 });

    const res = await buyer.post('/orders');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'pending_payment',
      customerId: buyer.userId,
      subtotalKopecks: 2 * 2_999_999 + 3 * 99_950,
      discount: { kind: 'large_order', percent: 10, amountKopecks: 629_985 },
      totalKopecks: 5_669_863,
    });
    expect(res.body.items).toHaveLength(2);

    expect(await stockOf(phone)).toBe(3);
    expect(await stockOf(cover)).toBe(7);
    expect((await buyer.get('/cart')).body.items).toEqual([]);
  });

  it('keeps the price snapshot in the order when the catalog price changes', async () => {
    await buyer.post('/cart/items', { productId: cover, quantity: 1 });
    const order = (await buyer.post('/orders')).body;
    await admin.patch(`/products/${cover}`, { priceKopecks: 1 });
    const fetched = await buyer.get(`/orders/${order.id}`);
    expect(fetched.body.totalKopecks).toBe(99_950);
  });

  it('rejects checkout of an empty cart', async () => {
    const res = await buyer.post('/orders');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('cart_empty');
  });

  it('rejects checkout when stock became insufficient and changes nothing', async () => {
    await buyer.post('/cart/items', { productId: phone, quantity: 2 });
    await buyer.post('/cart/items', { productId: cover, quantity: 2 });
    await admin.patch(`/products/${phone}`, { stock: 1 });

    const res = await buyer.post('/orders');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'insufficient_stock', details: { productId: phone, requested: 2, available: 1 } });

    expect(await stockOf(phone)).toBe(1);
    expect(await stockOf(cover)).toBe(10);
    expect((await buyer.get('/cart')).body.items).toHaveLength(2);
    expect((await buyer.get('/orders')).body).toEqual([]);
  });

  it('does not oversell when two customers race for the last items', async () => {
    const other = await registerCustomer(container, 'other@example.com');
    await admin.patch(`/products/${phone}`, { stock: 1 });
    await buyer.post('/cart/items', { productId: phone, quantity: 1 });
    await other.post('/cart/items', { productId: phone, quantity: 1 });

    const results = await Promise.all([buyer.post('/orders'), other.post('/orders')]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await stockOf(phone)).toBe(0);
  });

  it('cancels an unpaid order and returns stock to the warehouse', async () => {
    await buyer.post('/cart/items', { productId: phone, quantity: 2 });
    const order = (await buyer.post('/orders')).body;
    expect(await stockOf(phone)).toBe(3);

    const res = await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(await stockOf(phone)).toBe(5);

    const again = await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' });
    expect(again.status).toBe(409);
    expect(await stockOf(phone)).toBe(5);
  });

  it('shows customers only their own orders and admins all orders', async () => {
    const other = await registerCustomer(container, 'other@example.com');
    await buyer.post('/cart/items', { productId: phone, quantity: 1 });
    const mine = (await buyer.post('/orders')).body;
    await other.post('/cart/items', { productId: cover, quantity: 1 });
    const theirs = (await other.post('/orders')).body;

    const buyerList = await buyer.get('/orders');
    expect(buyerList.body.map((o: { id: string }) => o.id)).toEqual([mine.id]);

    const adminList = await admin.get('/orders');
    expect(adminList.body.map((o: { id: string }) => o.id).sort()).toEqual([mine.id, theirs.id].sort());

    expect((await buyer.get(`/orders/${theirs.id}`)).status).toBe(404);
    expect((await buyer.post(`/orders/${theirs.id}/cancel`, { reason: 'Передумал' })).status).toBe(404);
    expect((await admin.get(`/orders/${theirs.id}`)).status).toBe(200);
  });
});

describe('payments', () => {
  let admin: Client;
  let buyer: Client;
  let product: string;

  beforeEach(async () => {
    admin = await login(container, ADMIN.email, ADMIN.password);
    buyer = await registerCustomer(container, 'payer@example.com');
    product = await createProduct(admin, 'Кофемашина', 4_500_050, 3);
  });

  async function placeOrder(quantity = 1) {
    await buyer.post('/cart/items', { productId: product, quantity });
    const res = await buyer.post('/orders');
    expect(res.status).toBe(201);
    return res.body as { id: string; totalKopecks: number };
  }

  it('pays an order by card and marks it paid', async () => {
    const order = await placeOrder(2);
    const res = await buyer.post(`/orders/${order.id}/payment`, VALID_CARD);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ orderId: order.id, amountKopecks: 8_100_090, status: 'succeeded', cardLast4: '4242' }); // 90 001 ₽ − 10%
    expect(JSON.stringify(res.body)).not.toContain('4242424242424242');

    const fetched = await buyer.get(`/orders/${order.id}`);
    expect(fetched.body).toMatchObject({
      status: 'paid',
      payments: [expect.objectContaining({ paymentId: res.body.id, amountKopecks: 8_100_090 })],
      paidKopecks: 8_100_090,
      remainingKopecks: 0,
    });
  });

  it('does not allow paying twice', async () => {
    const order = await placeOrder();
    expect((await buyer.post(`/orders/${order.id}/payment`, VALID_CARD)).status).toBe(201);

    const second = await buyer.post(`/orders/${order.id}/payment`, VALID_CARD);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('order_not_payable');
    expect(await stockOf(product)).toBe(2);
  });

  it('pays only once when two payments race', async () => {
    const order = await placeOrder();
    const results = await Promise.all([
      buyer.post(`/orders/${order.id}/payment`, VALID_CARD),
      buyer.post(`/orders/${order.id}/payment`, VALID_CARD),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('keeps the order unpaid when the gateway declines the card', async () => {
    const order = await placeOrder();
    const res = await buyer.post(`/orders/${order.id}/payment`, DECLINED_CARD);
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe('payment_declined');

    expect((await buyer.get(`/orders/${order.id}`)).body.status).toBe('pending_payment');
    // после отказа можно оплатить другой картой
    expect((await buyer.post(`/orders/${order.id}/payment`, VALID_CARD)).status).toBe(201);
  });

  it('rejects invalid card data', async () => {
    const order = await placeOrder();
    expect((await buyer.post(`/orders/${order.id}/payment`, { ...VALID_CARD, cardNumber: '1234' })).status).toBe(400);
    expect((await buyer.post(`/orders/${order.id}/payment`, { ...VALID_CARD, expYear: 2020 })).status).toBe(400);
  });

  it('does not allow paying a cancelled order', async () => {
    const order = await placeOrder();
    await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' });
    const res = await buyer.post(`/orders/${order.id}/payment`, VALID_CARD);
    expect(res.status).toBe(409);
  });

  it('does not allow paying somebody else\'s order', async () => {
    const order = await placeOrder();
    const stranger = await registerCustomer(container, 'stranger@example.com');
    expect((await stranger.post(`/orders/${order.id}/payment`, VALID_CARD)).status).toBe(404);
    expect((await buyer.get(`/orders/${order.id}`)).body.status).toBe('pending_payment');
  });
});
