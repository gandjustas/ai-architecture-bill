import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app';
import { migrate, pool } from '../src/db';
import * as payments from '../src/payments';
import * as paypal from '../src/paypal';
import { cappedDiscount } from '../src/pricing';

let app: Express;

const GOOD_CARD = '4242424242424242';
const DECLINED_CARD = '4000000000000002';

async function register(
  email: string,
  role?: 'buyer' | 'manager' | 'support' | 'admin',
  region = 'Moscow'
) {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ email, password: 'secret123', region, ...(role ? { role } : {}) });
  expect(res.status).toBe(201);
  return { token: res.body.token as string, userId: res.body.user.id as number };
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function createProduct(
  adminToken: string,
  name: string,
  priceKopecks: number,
  stock: number,
  currency?: 'RUB' | 'USD' | 'EUR'
) {
  const res = await request(app)
    .post('/api/products')
    .set(auth(adminToken))
    .send({ name, priceKopecks, stock, ...(currency ? { currency } : {}) });
  expect(res.status).toBe(201);
  return res.body.product as {
    id: number;
    name: string;
    priceKopecks: number;
    currency: string;
    stock: number;
  };
}

async function addToCart(token: string, productId: number, quantity: number) {
  const res = await request(app)
    .post('/api/cart/items')
    .set(auth(token))
    .send({ productId, quantity });
  expect(res.status).toBe(201);
}

async function checkout(token: string, promoCode?: string, region = 'Moscow') {
  return request(app)
    .post('/api/orders')
    .set(auth(token))
    .send({
      deliveryAddress: { region, city: region, street: 'Main 1' },
      ...(promoCode === undefined ? {} : { promoCode }),
    });
}

async function getStock(productId: number): Promise<number> {
  const { rows } = await pool.query('SELECT stock FROM products WHERE id = $1', [productId]);
  return rows[0].stock;
}

function cancelOrder(token: string, orderId: number, reason = 'customer request') {
  return request(app).post(`/api/orders/${orderId}/cancel`).set(auth(token)).send({ reason });
}

async function getNotifications(orderId: number) {
  const { rows } = await pool.query(
    'SELECT user_id, order_id, message FROM notifications WHERE order_id = $1 ORDER BY id',
    [orderId]
  );
  return rows as { user_id: number; order_id: number; message: string }[];
}

beforeAll(async () => {
  await migrate();
  app = createApp();
});

beforeEach(async () => {
  await pool.query(
    'TRUNCATE notifications, refund_allocations, refund_items, refunds, payments, order_items, orders, cart_items, products, users RESTART IDENTITY CASCADE'
  );
});

afterAll(async () => {
  await pool.end();
});

describe('auth', () => {
  it('registers a buyer by default and logs in', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ email: 'buyer@shop.test', password: 'secret123', region: 'Moscow' });
    expect(reg.status).toBe(201);
    expect(reg.body.user.role).toBe('buyer');
    expect(reg.body.token).toBeTruthy();

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'buyer@shop.test', password: 'secret123', region: 'Moscow' });
    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe('buyer');
    expect(login.body.token).toBeTruthy();
  });

  it('registers an admin', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ email: 'admin@shop.test', password: 'secret123', role: 'admin', region: 'Moscow' });
    expect(reg.status).toBe(201);
    expect(reg.body.user.role).toBe('admin');
  });

  it('rejects duplicate email', async () => {
    await register('dup@shop.test');
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'dup@shop.test', password: 'secret123', region: 'Moscow' });
    expect(res.status).toBe(409);
  });

  it('rejects wrong password', async () => {
    await register('user@shop.test');
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'user@shop.test', password: 'wrong-pass' });
    expect(res.status).toBe(401);
  });

  it('rejects invalid role and short password', async () => {
    const badRole = await request(app)
      .post('/api/auth/register')
      .send({ email: 'x@shop.test', password: 'secret123', role: 'superuser', region: 'Moscow' });
    expect(badRole.status).toBe(400);
    const shortPass = await request(app)
      .post('/api/auth/register')
      .send({ email: 'y@shop.test', password: '123', region: 'Moscow' });
    expect(shortPass.status).toBe(400);
  });

  it('requires authentication for protected endpoints', async () => {
    const cart = await request(app).get('/api/cart');
    expect(cart.status).toBe(401);
    const orders = await request(app).get('/api/orders');
    expect(orders.status).toBe(401);
    const forged = await request(app).get('/api/cart').set(auth('1.deadbeef'));
    expect(forged.status).toBe(401);
  });
});

describe('catalog', () => {
  it('admin creates products, anyone can browse; prices are integer kopecks', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const product = await createProduct(admin.token, 'Keyboard', 199990, 5);
    expect(product.priceKopecks).toBe(199990);
    expect(product.stock).toBe(5);

    const list = await request(app).get('/api/products');
    expect(list.status).toBe(200);
    expect(list.body.products).toHaveLength(1);
    expect(list.body.products[0]).toMatchObject({
      name: 'Keyboard',
      priceKopecks: 199990,
      stock: 5,
    });
  });

  it('buyer cannot create or modify products', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const product = await createProduct(admin.token, 'Mouse', 50000, 3);

    const create = await request(app)
      .post('/api/products')
      .set(auth(buyer.token))
      .send({ name: 'Hack', priceKopecks: 1, stock: 100 });
    expect(create.status).toBe(403);

    const patch = await request(app)
      .patch(`/api/products/${product.id}`)
      .set(auth(buyer.token))
      .send({ stock: 999 });
    expect(patch.status).toBe(403);
  });

  it('admin updates price and stock; rejects fractional prices', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const product = await createProduct(admin.token, 'Monitor', 1000000, 2);
    const patch = await request(app)
      .patch(`/api/products/${product.id}`)
      .set(auth(admin.token))
      .send({ priceKopecks: 950050, stock: 10 });
    expect(patch.status).toBe(200);
    expect(patch.body.product).toMatchObject({ priceKopecks: 950050, stock: 10 });

    const bad = await request(app)
      .post('/api/products')
      .set(auth(admin.token))
      .send({ name: 'Bad', priceKopecks: 10.5, stock: 1 });
    expect(bad.status).toBe(400);
  });
});

describe('cart', () => {
  it('add, view, update quantity, remove', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Cable', 30000, 10);

    await addToCart(buyer.token, p.id, 2);
    await addToCart(buyer.token, p.id, 1); // accumulates

    let cart = await request(app).get('/api/cart').set(auth(buyer.token));
    expect(cart.status).toBe(200);
    expect(cart.body.items).toEqual([
      {
        productId: p.id,
        name: 'Cable',
        priceKopecks: 30000,
        currency: 'RUB',
        quantity: 3,
        stock: 10,
      },
    ]);

    const patch = await request(app)
      .patch(`/api/cart/items/${p.id}`)
      .set(auth(buyer.token))
      .send({ quantity: 5 });
    expect(patch.status).toBe(200);
    expect(patch.body.quantity).toBe(5);

    const del = await request(app)
      .delete(`/api/cart/items/${p.id}`)
      .set(auth(buyer.token));
    expect(del.status).toBe(204);

    cart = await request(app).get('/api/cart').set(auth(buyer.token));
    expect(cart.body.items).toEqual([]);
  });

  it('carts are per-user', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const a = await register('a@shop.test');
    const b = await register('b@shop.test');
    const p = await createProduct(admin.token, 'Hub', 150000, 10);
    await addToCart(a.token, p.id, 1);

    const cartB = await request(app).get('/api/cart').set(auth(b.token));
    expect(cartB.body.items).toEqual([]);
  });

  it('rejects unknown product and bad quantity', async () => {
    const buyer = await register('buyer@shop.test');
    const missing = await request(app)
      .post('/api/cart/items')
      .set(auth(buyer.token))
      .send({ productId: 9999, quantity: 1 });
    expect(missing.status).toBe(404);
    const badQty = await request(app)
      .post('/api/cart/items')
      .set(auth(buyer.token))
      .send({ productId: 1, quantity: 0 });
    expect(badQty.status).toBe(400);
  });
});

describe('checkout', () => {
  it('creates an order from the cart, decrements stock, clears the cart', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const keyboard = await createProduct(admin.token, 'Keyboard', 199990, 5);
    const mouse = await createProduct(admin.token, 'Mouse', 50000, 3);
    await addToCart(buyer.token, keyboard.id, 2);
    await addToCart(buyer.token, mouse.id, 1);

    const res = await checkout(buyer.token);
    expect(res.status).toBe(201);
    const order = res.body.order;
    expect(order.status).toBe('pending');
    expect(order.userId).toBe(buyer.userId);
    expect(order.totalKopecks).toBe(2 * 199990 + 50000);
    expect(order.items).toHaveLength(2);
    expect(order.items[0]).toMatchObject({
      productId: keyboard.id,
      quantity: 2,
      priceKopecks: 199990,
    });

    expect(await getStock(keyboard.id)).toBe(3);
    expect(await getStock(mouse.id)).toBe(2);

    const cart = await request(app).get('/api/cart').set(auth(buyer.token));
    expect(cart.body.items).toEqual([]);
  });

  it('rejects an empty cart', async () => {
    const buyer = await register('buyer@shop.test');
    const res = await checkout(buyer.token);
    expect(res.status).toBe(400);
  });

  it('rejects checkout when stock is insufficient and changes nothing', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'GPU', 10000000, 1);
    await addToCart(buyer.token, p.id, 2);

    const res = await checkout(buyer.token);
    expect(res.status).toBe(409);
    expect(await getStock(p.id)).toBe(1);

    const cart = await request(app).get('/api/cart').set(auth(buyer.token));
    expect(cart.body.items).toHaveLength(1);
    const orders = await request(app).get('/api/orders').set(auth(buyer.token));
    expect(orders.body.orders).toEqual([]);
  });

  it('concurrent checkouts cannot oversell the last item', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const a = await register('a@shop.test');
    const b = await register('b@shop.test');
    const p = await createProduct(admin.token, 'Limited edition', 250000, 1);
    await addToCart(a.token, p.id, 1);
    await addToCart(b.token, p.id, 1);

    const [resA, resB] = await Promise.all([checkout(a.token), checkout(b.token)]);
    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(await getStock(p.id)).toBe(0);

    const { rows } = await pool.query('SELECT count(*)::int AS n FROM orders');
    expect(rows[0].n).toBe(1);
  });
});

describe('payment', () => {
  it('pays a pending order with the stub gateway', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Book', 123456, 2);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);

    const pay = await request(app)
      .post(`/api/orders/${body.order.id}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    expect(pay.status).toBe(200);
    expect(pay.body.order.status).toBe('paid');
    expect(pay.body.order.paidAt).toBeTruthy();
    expect(pay.body.order.payments[0].method).toBe('card');
    expect(pay.body.order.payments[0].transactionId).toMatch(/^txn_/);
    expect(await getStock(p.id)).toBe(1); // payment does not touch stock again
  });

  it('declined card leaves the order pending and payable', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Book', 100000, 1);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);

    const declined = await request(app)
      .post(`/api/orders/${body.order.id}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: DECLINED_CARD });
    expect(declined.status).toBe(402);

    const retry = await request(app)
      .post(`/api/orders/${body.order.id}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    expect(retry.status).toBe(200);
    expect(retry.body.order.status).toBe('paid');
  });

  it('rejects double payment and invalid card numbers', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Book', 100000, 1);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);
    const orderId = body.order.id;

    const badCard = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: '1234' });
    expect(badCard.status).toBe(400);

    await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    const again = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    expect(again.status).toBe(409);
  });
});

describe('paypal payment', () => {
  async function pendingOrder(priceKopecks = 150000, stock = 2) {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Widget', priceKopecks, stock);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);
    return { buyer, product: p, orderId: body.order.id as number };
  }

  it('pays via PayPal with an explicit method choice', async () => {
    const { buyer, product, orderId } = await pendingOrder();
    const pay = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ method: 'paypal', paypalEmail: 'payer@paypal.test' });
    expect(pay.status).toBe(200);
    expect(pay.body.order.status).toBe('paid');
    expect(pay.body.order.payments[0].method).toBe('paypal');
    expect(pay.body.order.payments[0].transactionId).toMatch(/^pp_txn_/);
    expect(pay.body.order.paidAt).toBeTruthy();
    expect(await getStock(product.id)).toBe(1);
  });

  it('explicit card method also works', async () => {
    const { buyer, orderId } = await pendingOrder();
    const pay = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ method: 'card', cardNumber: GOOD_CARD });
    expect(pay.status).toBe(200);
    expect(pay.body.order.payments[0].method).toBe('card');
  });

  it('declined PayPal account leaves order pending; buyer can retry with card', async () => {
    const { buyer, orderId } = await pendingOrder();
    const declined = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ method: 'paypal', paypalEmail: 'decline@paypal.test' });
    expect(declined.status).toBe(402);

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe('pending');
    expect(view.body.order.payments).toEqual([]);

    const retry = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ method: 'card', cardNumber: GOOD_CARD });
    expect(retry.status).toBe(200);
    expect(retry.body.order.payments[0].method).toBe('card');
  });

  it('cancels a PayPal-paid order with a PayPal refund; double-pay is rejected', async () => {
    const { buyer, product, orderId } = await pendingOrder();
    await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ method: 'paypal', paypalEmail: 'payer@paypal.test' });

    const cancel = await cancelOrder(buyer.token, orderId);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('cancelled');
    expect(cancel.body.order.payments[0].method).toBe('paypal');
    expect(cancel.body.order.payments[0].refundTransactionId).toMatch(/^pp_re_/);
    expect(await getStock(product.id)).toBe(2);

    const notifications = await getNotifications(orderId);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].user_id).toBe(buyer.userId);

    const again = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ method: 'paypal', paypalEmail: 'payer@paypal.test' });
    expect(again.status).toBe(409);
  });

  it('validates method and method-specific fields', async () => {
    const { buyer, orderId } = await pendingOrder();
    const url = `/api/orders/${orderId}/pay`;

    const badMethod = await request(app)
      .post(url)
      .set(auth(buyer.token))
      .send({ method: 'crypto' });
    expect(badMethod.status).toBe(400);

    const paypalNoEmail = await request(app)
      .post(url)
      .set(auth(buyer.token))
      .send({ method: 'paypal' });
    expect(paypalNoEmail.status).toBe(400);

    const paypalBadEmail = await request(app)
      .post(url)
      .set(auth(buyer.token))
      .send({ method: 'paypal', paypalEmail: 'not-an-email' });
    expect(paypalBadEmail.status).toBe(400);

    const cardNoNumber = await request(app)
      .post(url)
      .set(auth(buyer.token))
      .send({ method: 'card' });
    expect(cardNoNumber.status).toBe(400);

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe('pending');
  });

  it("buyer cannot pay someone else's order via PayPal", async () => {
    const { orderId } = await pendingOrder();
    const other = await register('other@shop.test');
    const pay = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(other.token))
      .send({ method: 'paypal', paypalEmail: 'payer@paypal.test' });
    expect(pay.status).toBe(404);
  });
});

describe('cancellation', () => {
  it('cancels an unpaid order and restores stock', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Chair', 700000, 4);
    await addToCart(buyer.token, p.id, 3);
    const { body } = await checkout(buyer.token);
    expect(await getStock(p.id)).toBe(1);

    const cancel = await cancelOrder(buyer.token, body.order.id);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('cancelled');
    expect(await getStock(p.id)).toBe(4);
  });

  it('cancels a paid order with a refund through the card provider and restores stock', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Chair', 700000, 4);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);
    await request(app)
      .post(`/api/orders/${body.order.id}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });

    const cancel = await cancelOrder(buyer.token, body.order.id);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('cancelled');
    expect(cancel.body.order.payments[0].method).toBe('card');
    expect(cancel.body.order.payments[0].refundTransactionId).toMatch(/^re_/);
    expect(await getStock(p.id)).toBe(4);

    const notifications = await getNotifications(body.order.id);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].user_id).toBe(buyer.userId);
    expect(notifications[0].message).toContain('cancelled');
    expect(notifications[0].message).toContain('630000'); // 700000 minus 10% large-order discount
  });

  it('cannot cancel an already cancelled order (no double stock restore)', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Chair', 700000, 4);
    await addToCart(buyer.token, p.id, 2);
    const { body } = await checkout(buyer.token);
    await cancelOrder(buyer.token, body.order.id);

    const again = await cancelOrder(buyer.token, body.order.id);
    expect(again.status).toBe(409);
    expect(await getStock(p.id)).toBe(4);
  });

  it('cannot pay a cancelled order', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Chair', 700000, 4);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);
    await cancelOrder(buyer.token, body.order.id);

    const pay = await request(app)
      .post(`/api/orders/${body.order.id}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    expect(pay.status).toBe(409);
  });
});

describe('delivery and refund rules', () => {
  async function paidOrder(priceKopecks = 500000, stock = 5, quantity = 2) {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Desk', priceKopecks, stock);
    await addToCart(buyer.token, p.id, quantity);
    const { body } = await checkout(buyer.token);
    const pay = await request(app)
      .post(`/api/orders/${body.order.id}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    expect(pay.status).toBe(200);
    return { admin, buyer, product: p, orderId: body.order.id as number };
  }

  it('admin marks a paid order as delivered', async () => {
    const { admin, buyer, orderId } = await paidOrder();
    const deliver = await request(app)
      .post(`/api/orders/${orderId}/deliver`)
      .set(auth(admin.token));
    expect(deliver.status).toBe(200);
    expect(deliver.body.order.status).toBe('delivered');

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe('delivered');
  });

  it('buyer cannot mark an order as delivered', async () => {
    const { buyer, orderId } = await paidOrder();
    const deliver = await request(app)
      .post(`/api/orders/${orderId}/deliver`)
      .set(auth(buyer.token));
    expect(deliver.status).toBe(403);
  });

  it('only paid orders can be delivered', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Desk', 500000, 5);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);
    const orderId = body.order.id;

    const pending = await request(app)
      .post(`/api/orders/${orderId}/deliver`)
      .set(auth(admin.token));
    expect(pending.status).toBe(409);

    await cancelOrder(buyer.token, orderId);
    const cancelled = await request(app)
      .post(`/api/orders/${orderId}/deliver`)
      .set(auth(admin.token));
    expect(cancelled.status).toBe(409);

    const missing = await request(app)
      .post('/api/orders/9999/deliver')
      .set(auth(admin.token));
    expect(missing.status).toBe(404);
  });

  it('cannot deliver twice', async () => {
    const { admin, orderId } = await paidOrder();
    await request(app).post(`/api/orders/${orderId}/deliver`).set(auth(admin.token));
    const again = await request(app)
      .post(`/api/orders/${orderId}/deliver`)
      .set(auth(admin.token));
    expect(again.status).toBe(409);
  });

  it('cannot cancel a delivered order: no refund, no stock restore, no notification', async () => {
    const { admin, product, orderId } = await paidOrder();
    await request(app).post(`/api/orders/${orderId}/deliver`).set(auth(admin.token));
    const stockAfterDelivery = await getStock(product.id);

    const cancel = await cancelOrder(admin.token, orderId);
    expect(cancel.status).toBe(409);
    expect(await getStock(product.id)).toBe(stockAfterDelivery);

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(admin.token));
    expect(view.body.order.status).toBe('delivered');
    expect(view.body.order.payments[0].refundTransactionId).toBeNull();
    expect(await getNotifications(orderId)).toEqual([]);
  });

  it('cancelling a pending order notifies without a refund', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Desk', 500000, 5);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);

    const cancel = await cancelOrder(buyer.token, body.order.id);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.payments).toEqual([]);

    const notifications = await getNotifications(body.order.id);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].user_id).toBe(buyer.userId);
    expect(notifications[0].message).not.toContain('Refund');
  });

  it('admin cancels a buyer order: refund goes to provider, notification goes to the buyer', async () => {
    const { admin, buyer, product, orderId } = await paidOrder();
    const cancel = await cancelOrder(admin.token, orderId);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.payments[0].refundTransactionId).toMatch(/^re_/);
    expect(await getStock(product.id)).toBe(5);

    const notifications = await getNotifications(orderId);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].user_id).toBe(buyer.userId);
    expect(notifications[0].user_id).not.toBe(admin.userId);
  });

  it('second cancel of a refunded order is rejected: no double refund or notification', async () => {
    const { buyer, product, orderId } = await paidOrder();
    await cancelOrder(buyer.token, orderId);
    const stockAfterCancel = await getStock(product.id);

    const again = await cancelOrder(buyer.token, orderId);
    expect(again.status).toBe(409);
    expect(await getStock(product.id)).toBe(stockAfterCancel);
    expect(await getNotifications(orderId)).toHaveLength(1);
  });
});

describe('multi-currency', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('products default to RUB and can be created in USD/EUR', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const rub = await createProduct(admin.token, 'Rub item', 100000, 5);
    const usd = await createProduct(admin.token, 'Usd item', 1999, 5, 'USD');
    const eur = await createProduct(admin.token, 'Eur item', 1500, 5, 'EUR');
    expect(rub.currency).toBe('RUB');
    expect(usd.currency).toBe('USD');
    expect(eur.currency).toBe('EUR');

    const list = await request(app).get('/api/products');
    expect(list.body.products.map((p: { currency: string }) => p.currency)).toEqual([
      'RUB',
      'USD',
      'EUR',
    ]);
  });

  it('rejects unsupported currency and allows admin to change it', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const bad = await request(app)
      .post('/api/products')
      .set(auth(admin.token))
      .send({ name: 'Bad', priceKopecks: 100, stock: 1, currency: 'GBP' });
    expect(bad.status).toBe(400);

    const p = await createProduct(admin.token, 'Item', 100000, 1);
    const patch = await request(app)
      .patch(`/api/products/${p.id}`)
      .set(auth(admin.token))
      .send({ currency: 'USD', priceKopecks: 1200 });
    expect(patch.status).toBe(200);
    expect(patch.body.product).toMatchObject({ currency: 'USD', priceKopecks: 1200 });
  });

  it('cart shows product currency', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const usd = await createProduct(admin.token, 'Usd item', 1999, 5, 'USD');
    await addToCart(buyer.token, usd.id, 1);
    const cart = await request(app).get('/api/cart').set(auth(buyer.token));
    expect(cart.body.items[0]).toMatchObject({ currency: 'USD', priceKopecks: 1999 });
  });

  it('rejects checkout with mixed currencies and changes nothing', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const rub = await createProduct(admin.token, 'Rub item', 100000, 5);
    const usd = await createProduct(admin.token, 'Usd item', 1999, 5, 'USD');
    await addToCart(buyer.token, rub.id, 1);
    await addToCart(buyer.token, usd.id, 1);

    const res = await checkout(buyer.token);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('currenc');
    expect(await getStock(rub.id)).toBe(5);
    expect(await getStock(usd.id)).toBe(5);

    const cart = await request(app).get('/api/cart').set(auth(buyer.token));
    expect(cart.body.items).toHaveLength(2);
    const orders = await request(app).get('/api/orders').set(auth(buyer.token));
    expect(orders.body.orders).toEqual([]);
  });

  it('same-currency USD order works; card charge and refund use the order currency', async () => {
    const chargeSpy = vi.spyOn(payments, 'chargeCard');
    const refundSpy = vi.spyOn(payments, 'refundCard');
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const a = await createProduct(admin.token, 'Usd A', 1999, 5, 'USD');
    const b = await createProduct(admin.token, 'Usd B', 500, 5, 'USD');
    await addToCart(buyer.token, a.id, 2);
    await addToCart(buyer.token, b.id, 1);

    const res = await checkout(buyer.token);
    expect(res.status).toBe(201);
    expect(res.body.order.currency).toBe('USD');
    expect(res.body.order.totalKopecks).toBe(2 * 1999 + 500);
    const orderId = res.body.order.id;

    const pay = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ method: 'card', cardNumber: GOOD_CARD });
    expect(pay.status).toBe(200);
    expect(chargeSpy).toHaveBeenCalledWith(GOOD_CARD, 4498, 'USD');

    const cancel = await cancelOrder(buyer.token, orderId);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.payments[0].refundTransactionId).toMatch(/^re_/);
    expect(refundSpy).toHaveBeenCalledWith(
      pay.body.order.payments[0].transactionId,
      4498,
      'USD',
      'customer request'
    );
    expect(await getStock(a.id)).toBe(5);
    expect(await getStock(b.id)).toBe(5);
  });

  it('EUR PayPal payment and refund use the order currency', async () => {
    const createSpy = vi.spyOn(paypal, 'createPayment');
    const refundSpy = vi.spyOn(paypal, 'refundCapturedPayment');
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Eur item', 1550, 3, 'EUR');
    await addToCart(buyer.token, p.id, 2);

    const res = await checkout(buyer.token);
    expect(res.status).toBe(201);
    expect(res.body.order.currency).toBe('EUR');
    expect(res.body.order.totalKopecks).toBe(3100);
    const orderId = res.body.order.id;

    const pay = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ method: 'paypal', paypalEmail: 'payer@paypal.test' });
    expect(pay.status).toBe(200);
    expect(createSpy).toHaveBeenCalledWith(3100, 'EUR');

    const cancel = await cancelOrder(buyer.token, orderId);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.payments[0].refundTransactionId).toMatch(/^pp_re_/);
    expect(refundSpy).toHaveBeenCalledWith(
      pay.body.order.payments[0].transactionId,
      3100,
      'EUR',
      'customer request'
    );
    expect(await getStock(p.id)).toBe(3);
  });

  it('removing the foreign-currency item lets checkout succeed', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const rub = await createProduct(admin.token, 'Rub item', 100000, 5);
    const eur = await createProduct(admin.token, 'Eur item', 1500, 5, 'EUR');
    await addToCart(buyer.token, rub.id, 1);
    await addToCart(buyer.token, eur.id, 1);
    expect((await checkout(buyer.token)).status).toBe(409);

    await request(app).delete(`/api/cart/items/${eur.id}`).set(auth(buyer.token));
    const res = await checkout(buyer.token);
    expect(res.status).toBe(201);
    expect(res.body.order.currency).toBe('RUB');
    expect(res.body.order.totalKopecks).toBe(100000);
  });
});

describe('minimum payable amount', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function orderFor(
    priceKopecks: number,
    currency?: 'RUB' | 'USD' | 'EUR',
    quantity = 1
  ) {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Cheap item', priceKopecks, 10, currency);
    await addToCart(buyer.token, p.id, quantity);
    const res = await checkout(buyer.token);
    expect(res.status).toBe(201);
    return { buyer, product: p, orderId: res.body.order.id as number };
  }

  function payCard(token: string, orderId: number) {
    return request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(token))
      .send({ method: 'card', cardNumber: GOOD_CARD });
  }

  function payPayPal(token: string, orderId: number) {
    return request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(token))
      .send({ method: 'paypal', paypalEmail: 'payer@paypal.test' });
  }

  it('rejects RUB orders below 100 rubles for both payment methods without calling gateways', async () => {
    const chargeSpy = vi.spyOn(payments, 'chargeCard');
    const paypalSpy = vi.spyOn(paypal, 'createPayment');
    const { buyer, orderId } = await orderFor(9999);

    const card = await payCard(buyer.token, orderId);
    expect(card.status).toBe(409);
    expect(card.body.error).toContain('minimum');
    const pp = await payPayPal(buyer.token, orderId);
    expect(pp.status).toBe(409);
    expect(chargeSpy).not.toHaveBeenCalled();
    expect(paypalSpy).not.toHaveBeenCalled();

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe('pending');
  });

  it('accepts exactly 100 rubles', async () => {
    const { buyer, orderId } = await orderFor(10000);
    const pay = await payCard(buyer.token, orderId);
    expect(pay.status).toBe(200);
    expect(pay.body.order.status).toBe('paid');
  });

  it('applies the 2 USD threshold to USD orders', async () => {
    const below = await orderFor(199, 'USD');
    expect((await payCard(below.buyer.token, below.orderId)).status).toBe(409);
    expect((await payPayPal(below.buyer.token, below.orderId)).status).toBe(409);
  });

  it('accepts exactly 2 USD', async () => {
    const { buyer, orderId } = await orderFor(200, 'USD');
    expect((await payPayPal(buyer.token, orderId)).status).toBe(200);
  });

  it('applies the 2 EUR threshold to EUR orders', async () => {
    const below = await orderFor(199, 'EUR');
    expect((await payCard(below.buyer.token, below.orderId)).status).toBe(409);
  });

  it('accepts exactly 2 EUR', async () => {
    const { buyer, orderId } = await orderFor(200, 'EUR');
    expect((await payCard(buyer.token, orderId)).status).toBe(200);
  });

  it('threshold applies to the order total, not the unit price', async () => {
    const { buyer, orderId } = await orderFor(6000, 'RUB', 2); // 12000 total
    expect((await payCard(buyer.token, orderId)).status).toBe(200);
  });

  it('a below-minimum order can still be cancelled with stock restore', async () => {
    const { buyer, product, orderId } = await orderFor(500);
    expect(await getStock(product.id)).toBe(9);
    const cancel = await cancelOrder(buyer.token, orderId);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.payments).toEqual([]);
    expect(await getStock(product.id)).toBe(10);
  });
});

describe('staff roles', () => {
  async function buyerWithPaidOrder(method: 'card' | 'paypal' = 'card') {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Thing', 250000, 5);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);
    const pay = await request(app)
      .post(`/api/orders/${body.order.id}/pay`)
      .set(auth(buyer.token))
      .send(
        method === 'card'
          ? { method: 'card', cardNumber: GOOD_CARD }
          : { method: 'paypal', paypalEmail: 'payer@paypal.test' }
      );
    expect(pay.status).toBe(200);
    return { admin, buyer, product: p, orderId: body.order.id as number };
  }

  it('registers manager and support roles', async () => {
    const manager = await register('manager@shop.test', 'manager');
    const support = await register('support@shop.test', 'support');
    expect(manager.userId).toBeGreaterThan(0);
    expect(support.userId).toBeGreaterThan(0);

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'manager@shop.test', password: 'secret123' });
    expect(login.body.user.role).toBe('manager');
  });

  it('manager sees all orders but buyer still sees only own', async () => {
    const { buyer, orderId } = await buyerWithPaidOrder();
    const other = await register('other@shop.test');
    const manager = await register('manager@shop.test', 'manager');

    const list = await request(app).get('/api/orders').set(auth(manager.token));
    expect(list.status).toBe(200);
    expect(list.body.orders.map((o: { id: number }) => o.id)).toEqual([orderId]);

    const detail = await request(app).get(`/api/orders/${orderId}`).set(auth(manager.token));
    expect(detail.status).toBe(200);

    const otherList = await request(app).get('/api/orders').set(auth(other.token));
    expect(otherList.body.orders).toEqual([]);
    const otherDetail = await request(app)
      .get(`/api/orders/${orderId}`)
      .set(auth(other.token));
    expect(otherDetail.status).toBe(404);
    expect(buyer.userId).toBeGreaterThan(0);
  });

  it('manager can cancel same-region orders but cannot mark them delivered', async () => {
    const { product, orderId } = await buyerWithPaidOrder();
    const manager = await register('manager@shop.test', 'manager');

    const cancel = await cancelOrder(manager.token, orderId, 'manager decision');
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('cancelled');
    expect(cancel.body.order.payments[0].refundTransactionId).toMatch(/^re_/);
    expect(await getStock(product.id)).toBe(5);

    const second = await buyerWithPaidOrderFresh();
    const deliver = await request(app)
      .post(`/api/orders/${second}/deliver`)
      .set(auth(manager.token));
    expect(deliver.status).toBe(403);
  });

  async function buyerWithPaidOrderFresh() {
    const admin = await register('admin2@shop.test', 'admin');
    const buyer = await register('buyer2@shop.test');
    const p = await createProduct(admin.token, 'Thing2', 250000, 5);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);
    await request(app)
      .post(`/api/orders/${body.order.id}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    return body.order.id as number;
  }

  it('admin can cancel any order', async () => {
    const { admin, product, orderId } = await buyerWithPaidOrder('paypal');
    const cancel = await cancelOrder(admin.token, orderId);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('cancelled');
    expect(cancel.body.order.payments[0].refundTransactionId).toMatch(/^pp_re_/);
    expect(await getStock(product.id)).toBe(5);
  });

  it('support sees payments with amounts, currencies and refunds', async () => {
    const { admin, buyer, orderId } = await buyerWithPaidOrder('card');
    const support = await register('support@shop.test', 'support');

    const before = await request(app).get('/api/payments').set(auth(support.token));
    expect(before.status).toBe(200);
    expect(before.body.payments).toHaveLength(1);
    expect(before.body.payments[0]).toMatchObject({
      orderId,
      userId: buyer.userId,
      method: 'card',
      amountKopecks: 250000,
      currency: 'RUB',
      orderStatus: 'paid',
      refundTransactionId: null,
    });
    expect(before.body.payments[0].transactionId).toMatch(/^txn_/);

    await cancelOrder(admin.token, orderId);

    const after = await request(app).get('/api/payments').set(auth(support.token));
    expect(after.body.payments[0].orderStatus).toBe('cancelled');
    expect(after.body.payments[0].refundTransactionId).toMatch(/^re_/);
  });

  it('payments view is closed to buyers and managers', async () => {
    await buyerWithPaidOrder();
    const buyer2 = await register('buyer2@shop.test');
    const manager = await register('manager@shop.test', 'manager');
    const asBuyer = await request(app).get('/api/payments').set(auth(buyer2.token));
    expect(asBuyer.status).toBe(403);
    const asManager = await request(app).get('/api/payments').set(auth(manager.token));
    expect(asManager.status).toBe(403);
    const anonymous = await request(app).get('/api/payments');
    expect(anonymous.status).toBe(401);
  });

  it('support cannot issue a refund even on their own paid order', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const support = await register('support@shop.test', 'support');
    const p = await createProduct(admin.token, 'Thing', 250000, 5);
    await addToCart(support.token, p.id, 1);
    const { body } = await checkout(support.token);
    await request(app)
      .post(`/api/orders/${body.order.id}/pay`)
      .set(auth(support.token))
      .send({ cardNumber: GOOD_CARD });

    const cancel = await cancelOrder(support.token, body.order.id);
    expect(cancel.status).toBe(403);
    expect(await getStock(p.id)).toBe(4);

    const view = await request(app).get('/api/payments').set(auth(support.token));
    expect(view.body.payments[0].orderStatus).toBe('paid');
    expect(view.body.payments[0].refundTransactionId).toBeNull();
  });

  it("support cannot cancel someone else's paid order", async () => {
    const { product, orderId } = await buyerWithPaidOrder();
    const support = await register('support@shop.test', 'support');
    const cancel = await cancelOrder(support.token, orderId);
    expect(cancel.status).toBe(404);
    expect(await getStock(product.id)).toBe(4);
  });

  it('support can cancel their own unpaid order (no refund involved)', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const support = await register('support@shop.test', 'support');
    const p = await createProduct(admin.token, 'Thing', 250000, 5);
    await addToCart(support.token, p.id, 2);
    const { body } = await checkout(support.token);

    const cancel = await cancelOrder(support.token, body.order.id);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.payments).toEqual([]);
    expect(await getStock(p.id)).toBe(5);
  });

  it('support order list shows only own orders', async () => {
    const { orderId } = await buyerWithPaidOrder();
    const support = await register('support@shop.test', 'support');
    const list = await request(app).get('/api/orders').set(auth(support.token));
    expect(list.status).toBe(200);
    expect(list.body.orders).toEqual([]);
    const detail = await request(app).get(`/api/orders/${orderId}`).set(auth(support.token));
    expect(detail.status).toBe(404);
  });
});

describe('assembly stage and cancellation reason', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function orderWithBuyer(pay: boolean) {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Gadget', 300000, 5);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);
    const orderId = body.order.id as number;
    if (pay) {
      const res = await request(app)
        .post(`/api/orders/${orderId}/pay`)
        .set(auth(buyer.token))
        .send({ cardNumber: GOOD_CARD });
      expect(res.status).toBe(200);
    }
    return { admin, buyer, product: p, orderId };
  }

  function startAssembly(token: string, orderId: number) {
    return request(app).post(`/api/orders/${orderId}/start-assembly`).set(auth(token));
  }

  it('manager starts assembly; buyer sees the flag', async () => {
    const { buyer, orderId } = await orderWithBuyer(true);
    const manager = await register('manager@shop.test', 'manager');
    const res = await startAssembly(manager.token, orderId);
    expect(res.status).toBe(200);
    expect(res.body.order.assemblyStarted).toBe(true);

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    expect(view.body.order.assemblyStarted).toBe(true);
  });

  it('admin can start assembly; buyer and support cannot', async () => {
    const { admin, buyer, orderId } = await orderWithBuyer(true);
    const support = await register('support@shop.test', 'support');
    expect((await startAssembly(buyer.token, orderId)).status).toBe(403);
    expect((await startAssembly(support.token, orderId)).status).toBe(403);
    expect((await startAssembly(admin.token, orderId)).status).toBe(200);
  });

  it('assembly can start on an unpaid order', async () => {
    const { admin, orderId } = await orderWithBuyer(false);
    const res = await startAssembly(admin.token, orderId);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('pending');
    expect(res.body.order.assemblyStarted).toBe(true);
  });

  it('assembly cannot start twice or on cancelled/delivered orders', async () => {
    const { admin, buyer, orderId } = await orderWithBuyer(true);
    await startAssembly(admin.token, orderId);
    expect((await startAssembly(admin.token, orderId)).status).toBe(409);

    const second = await orderWithBuyerFresh(admin.token, buyer.token);
    await cancelOrder(buyer.token, second);
    expect((await startAssembly(admin.token, second)).status).toBe(409);

    const third = await orderWithBuyerFresh(admin.token, buyer.token);
    await request(app)
      .post(`/api/orders/${third}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    await request(app).post(`/api/orders/${third}/deliver`).set(auth(admin.token));
    expect((await startAssembly(admin.token, third)).status).toBe(409);

    expect((await startAssembly(admin.token, 9999)).status).toBe(404);
  });

  async function orderWithBuyerFresh(adminToken: string, buyerToken: string) {
    const p = await createProduct(adminToken, 'Extra', 300000, 100);
    await addToCart(buyerToken, p.id, 1);
    const { body } = await checkout(buyerToken);
    return body.order.id as number;
  }

  it('paid order cannot be cancelled after assembly started: no refund, no stock restore', async () => {
    const { admin, buyer, product, orderId } = await orderWithBuyer(true);
    await startAssembly(admin.token, orderId);

    const cancel = await cancelOrder(buyer.token, orderId, 'changed my mind');
    expect(cancel.status).toBe(409);
    expect(cancel.body.error).toContain('assembly');
    expect(await getStock(product.id)).toBe(4);

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe('paid');
    expect(view.body.order.payments[0].refundTransactionId).toBeNull();
    expect(await getNotifications(orderId)).toEqual([]);
  });

  it('admin also cannot cancel after assembly started', async () => {
    const { admin, orderId } = await orderWithBuyer(true);
    await startAssembly(admin.token, orderId);
    const cancel = await cancelOrder(admin.token, orderId, 'fraud suspected');
    expect(cancel.status).toBe(409);
  });

  it('unpaid order cannot be cancelled after assembly started', async () => {
    const { admin, buyer, product, orderId } = await orderWithBuyer(false);
    await startAssembly(admin.token, orderId);
    const cancel = await cancelOrder(buyer.token, orderId, 'changed my mind');
    expect(cancel.status).toBe(409);
    expect(await getStock(product.id)).toBe(4);
  });

  it('cancellation requires a reason', async () => {
    const { buyer, orderId } = await orderWithBuyer(false);
    const noReason = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set(auth(buyer.token))
      .send({});
    expect(noReason.status).toBe(400);
    const emptyReason = await cancelOrder(buyer.token, orderId, '   ');
    expect(emptyReason.status).toBe(400);

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    expect(view.body.order.status).toBe('pending');
  });

  it('reason is stored, passed to the card refund and included in the notification', async () => {
    const refundSpy = vi.spyOn(payments, 'refundCard');
    const { buyer, orderId } = await orderWithBuyer(true);
    const reason = 'arrived too late for the event';

    const cancel = await cancelOrder(buyer.token, orderId, reason);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.cancellationReason).toBe(reason);
    expect(refundSpy).toHaveBeenCalledWith(
      cancel.body.order.payments[0].transactionId,
      300000,
      'RUB',
      reason
    );

    const notifications = await getNotifications(orderId);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].message).toContain(reason);
  });

  it('reason is passed to the PayPal refund', async () => {
    const refundSpy = vi.spyOn(paypal, 'refundCapturedPayment');
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Gadget', 300000, 5);
    await addToCart(buyer.token, p.id, 1);
    const { body } = await checkout(buyer.token);
    await request(app)
      .post(`/api/orders/${body.order.id}/pay`)
      .set(auth(buyer.token))
      .send({ method: 'paypal', paypalEmail: 'payer@paypal.test' });

    const reason = 'duplicate order';
    const cancel = await cancelOrder(buyer.token, body.order.id, reason);
    expect(cancel.status).toBe(200);
    expect(refundSpy).toHaveBeenCalledWith(
      cancel.body.order.payments[0].transactionId,
      300000,
      'RUB',
      reason
    );
    expect((await getNotifications(body.order.id))[0].message).toContain(reason);
  });

  it('reason is stored and notified for unpaid cancellation too', async () => {
    const { buyer, orderId } = await orderWithBuyer(false);
    const reason = 'found a better price';
    const cancel = await cancelOrder(buyer.token, orderId, reason);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.cancellationReason).toBe(reason);
    expect((await getNotifications(orderId))[0].message).toContain(reason);
  });

  it('assembly does not block payment or delivery', async () => {
    const { admin, buyer, orderId } = await orderWithBuyer(false);
    await startAssembly(admin.token, orderId);
    const pay = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    expect(pay.status).toBe(200);
    const deliver = await request(app)
      .post(`/api/orders/${orderId}/deliver`)
      .set(auth(admin.token));
    expect(deliver.status).toBe(200);
  });
});

describe('discounts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function orderFor(priceKopecks: number, quantity: number, promo?: string, currency?: 'RUB' | 'USD' | 'EUR') {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Pricy', priceKopecks, 100, currency);
    await addToCart(buyer.token, p.id, quantity);
    const res = await checkout(buyer.token, promo);
    return { admin, buyer, product: p, res };
  }

  it('discount is capped at 50% and rounded down (unit)', () => {
    expect(cappedDiscount(1000, 80)).toBe(500);
    expect(cappedDiscount(1000, 20)).toBe(200);
    expect(cappedDiscount(999, 10)).toBe(99);
    expect(cappedDiscount(0, 20)).toBe(0);
  });

  it('no discount at exactly 5000 rubles', async () => {
    const { res } = await orderFor(500000, 1);
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({
      subtotalKopecks: 500000,
      discountKopecks: 0,
      totalKopecks: 500000,
      promoCode: null,
    });
  });

  it('10% discount above 5000 rubles', async () => {
    const { res } = await orderFor(600000, 1);
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({
      subtotalKopecks: 600000,
      discountKopecks: 60000,
      totalKopecks: 540000,
    });
  });

  it('SALE20 gives 20% on a small order', async () => {
    const { res } = await orderFor(100000, 1, 'SALE20');
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({
      subtotalKopecks: 100000,
      discountKopecks: 20000,
      totalKopecks: 80000,
      promoCode: 'SALE20',
    });
  });

  it('discounts do not stack: the larger one applies', async () => {
    const { res } = await orderFor(600000, 1, 'SALE20');
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({
      subtotalKopecks: 600000,
      discountKopecks: 120000, // 20%, not 30%
      totalKopecks: 480000,
    });
  });

  it('accepts the promo code case-insensitively', async () => {
    const { res } = await orderFor(100000, 1, 'sale20');
    expect(res.status).toBe(201);
    expect(res.body.order.promoCode).toBe('SALE20');
    expect(res.body.order.totalKopecks).toBe(80000);
  });

  it('rejects an unknown promo code and changes nothing', async () => {
    const { buyer, product, res } = await orderFor(100000, 1, 'FREE100');
    expect(res.status).toBe(400);
    expect(await getStock(product.id)).toBe(100);
    const orders = await request(app).get('/api/orders').set(auth(buyer.token));
    expect(orders.body.orders).toEqual([]);
  });

  it('payment charges the discounted total', async () => {
    const chargeSpy = vi.spyOn(payments, 'chargeCard');
    const { buyer, res } = await orderFor(600000, 1);
    const pay = await request(app)
      .post(`/api/orders/${res.body.order.id}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    expect(pay.status).toBe(200);
    expect(chargeSpy).toHaveBeenCalledWith(GOOD_CARD, 540000, 'RUB');
  });

  it('minimum payable amount applies to the discounted total', async () => {
    const { buyer, res } = await orderFor(12000, 1, 'SALE20'); // 9600 after discount
    expect(res.body.order.totalKopecks).toBe(9600);
    const pay = await request(app)
      .post(`/api/orders/${res.body.order.id}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    expect(pay.status).toBe(409);
    expect(pay.body.error).toContain('minimum');
  });

  it('refund returns the discounted total and notification uses it', async () => {
    const refundSpy = vi.spyOn(payments, 'refundCard');
    const { buyer, res } = await orderFor(600000, 1);
    const orderId = res.body.order.id;
    const pay = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    expect(pay.status).toBe(200);

    const cancel = await cancelOrder(buyer.token, orderId, 'no longer needed');
    expect(cancel.status).toBe(200);
    expect(refundSpy).toHaveBeenCalledWith(
      pay.body.order.payments[0].transactionId,
      540000,
      'RUB',
      'no longer needed'
    );
    const notifications = await getNotifications(orderId);
    expect(notifications[0].message).toContain('540000');
  });

  it('large-order threshold uses the currency equivalent (60 USD -> 10%)', async () => {
    const { res } = await orderFor(6000, 1, undefined, 'USD');
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({
      currency: 'USD',
      subtotalKopecks: 6000,
      discountKopecks: 600,
      totalKopecks: 5400,
    });
  });

  it('no large-order discount at exactly 50 USD', async () => {
    const { res } = await orderFor(5000, 1, undefined, 'USD');
    expect(res.body.order.discountKopecks).toBe(0);
    expect(res.body.order.totalKopecks).toBe(5000);
  });
});

describe('partial payments', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function freshOrder(priceKopecks = 300000) {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Split item', priceKopecks, 10);
    await addToCart(buyer.token, p.id, 1);
    const res = await checkout(buyer.token);
    expect(res.status).toBe(201);
    return { admin, buyer, product: p, orderId: res.body.order.id as number };
  }

  function pay(token: string, orderId: number, body: Record<string, unknown>) {
    return request(app).post(`/api/orders/${orderId}/pay`).set(auth(token)).send(body);
  }

  it('two card installments complete the order', async () => {
    const { buyer, orderId } = await freshOrder();
    const first = await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 100000,
    });
    expect(first.status).toBe(200);
    expect(first.body.order.status).toBe('pending');
    expect(first.body.order.paidKopecks).toBe(100000);
    expect(first.body.order.remainingKopecks).toBe(200000);
    expect(first.body.order.payments).toHaveLength(1);
    expect(first.body.order.paidAt).toBeNull();

    const second = await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 200000,
    });
    expect(second.status).toBe(200);
    expect(second.body.order.status).toBe('paid');
    expect(second.body.order.paidKopecks).toBe(300000);
    expect(second.body.order.remainingKopecks).toBe(0);
    expect(second.body.order.payments).toHaveLength(2);
    expect(second.body.order.paidAt).toBeTruthy();
  });

  it('installments can mix card and PayPal', async () => {
    const { buyer, orderId } = await freshOrder();
    await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 100000,
    });
    const rest = await pay(buyer.token, orderId, {
      method: 'paypal',
      paypalEmail: 'payer@paypal.test',
      amountKopecks: 200000,
    });
    expect(rest.status).toBe(200);
    expect(rest.body.order.status).toBe('paid');
    expect(rest.body.order.payments[0].method).toBe('card');
    expect(rest.body.order.payments[0].transactionId).toMatch(/^txn_/);
    expect(rest.body.order.payments[1].method).toBe('paypal');
    expect(rest.body.order.payments[1].transactionId).toMatch(/^pp_txn_/);
  });

  it('omitted amount pays the remaining balance', async () => {
    const { buyer, orderId } = await freshOrder();
    await pay(buyer.token, orderId, {
      method: 'paypal',
      paypalEmail: 'payer@paypal.test',
      amountKopecks: 100000,
    });
    const rest = await pay(buyer.token, orderId, { method: 'card', cardNumber: GOOD_CARD });
    expect(rest.status).toBe(200);
    expect(rest.body.order.status).toBe('paid');
    expect(rest.body.order.payments[1].amountKopecks).toBe(200000);
  });

  it('overpayment is rejected and does not record a payment', async () => {
    const { buyer, orderId } = await freshOrder();
    const tooMuch = await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 400000,
    });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error).toContain('overpayment');

    await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 100000,
    });
    const overRest = await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 250000,
    });
    expect(overRest.status).toBe(409);

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    expect(view.body.order.paidKopecks).toBe(100000);
    expect(view.body.order.payments).toHaveLength(1);
    expect(view.body.order.status).toBe('pending');
  });

  it('rejects invalid installment amounts', async () => {
    const { buyer, orderId } = await freshOrder();
    for (const amount of [0, -5, 1.5]) {
      const res = await pay(buyer.token, orderId, {
        method: 'card',
        cardNumber: GOOD_CARD,
        amountKopecks: amount,
      });
      expect(res.status).toBe(400);
    }
  });

  it('declined installments do not count toward the total', async () => {
    const { buyer, orderId } = await freshOrder();
    const declinedCard = await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: DECLINED_CARD,
      amountKopecks: 100000,
    });
    expect(declinedCard.status).toBe(402);
    const declinedPayPal = await pay(buyer.token, orderId, {
      method: 'paypal',
      paypalEmail: 'decline@paypal.test',
      amountKopecks: 100000,
    });
    expect(declinedPayPal.status).toBe(402);

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    expect(view.body.order.paidKopecks).toBe(0);
    expect(view.body.order.payments).toEqual([]);

    const full = await pay(buyer.token, orderId, { method: 'card', cardNumber: GOOD_CARD });
    expect(full.status).toBe(200);
    expect(full.body.order.status).toBe('paid');
  });

  it('concurrent installments cannot overpay', async () => {
    const { buyer, orderId } = await freshOrder();
    const body = { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 200000 };
    const [a, b] = await Promise.all([
      pay(buyer.token, orderId, body),
      pay(buyer.token, orderId, body),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);

    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    expect(view.body.order.paidKopecks).toBe(200000);
    expect(view.body.order.payments).toHaveLength(1);
    expect(view.body.order.status).toBe('pending');
  });

  it('cancellation refunds every successful payment through its own provider', async () => {
    const cardRefundSpy = vi.spyOn(payments, 'refundCard');
    const paypalRefundSpy = vi.spyOn(paypal, 'refundCapturedPayment');
    const { buyer, product, orderId } = await freshOrder();
    await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 100000,
    });
    await pay(buyer.token, orderId, {
      method: 'paypal',
      paypalEmail: 'payer@paypal.test',
      amountKopecks: 200000,
    });

    const reason = 'split refund test';
    const cancel = await cancelOrder(buyer.token, orderId, reason);
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('cancelled');
    const [p1, p2] = cancel.body.order.payments;
    expect(p1.refundTransactionId).toMatch(/^re_/);
    expect(p2.refundTransactionId).toMatch(/^pp_re_/);
    expect(cardRefundSpy).toHaveBeenCalledWith(p1.transactionId, 100000, 'RUB', reason);
    expect(paypalRefundSpy).toHaveBeenCalledWith(p2.transactionId, 200000, 'RUB', reason);
    expect(await getStock(product.id)).toBe(10);

    const notifications = await getNotifications(orderId);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].message).toContain('300000');
    expect(notifications[0].message).toContain(reason);
  });

  it('cancelling a partially paid order refunds only the successful payments', async () => {
    const refundSpy = vi.spyOn(payments, 'refundCard');
    const { buyer, product, orderId } = await freshOrder();
    await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 100000,
    });

    const cancel = await cancelOrder(buyer.token, orderId, 'partial cancel');
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('cancelled');
    expect(cancel.body.order.payments).toHaveLength(1);
    expect(cancel.body.order.payments[0].refundTransactionId).toMatch(/^re_/);
    expect(refundSpy).toHaveBeenCalledWith(
      cancel.body.order.payments[0].transactionId,
      100000,
      'RUB',
      'partial cancel'
    );
    expect(await getStock(product.id)).toBe(10);
    expect((await getNotifications(orderId))[0].message).toContain('100000');
  });

  it('support cannot cancel an order that has partial payments', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const support = await register('support@shop.test', 'support');
    const p = await createProduct(admin.token, 'Split item', 300000, 10);
    await addToCart(support.token, p.id, 1);
    const { body } = await checkout(support.token);
    await pay(support.token, body.order.id, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 100000,
    });
    const cancel = await cancelOrder(support.token, body.order.id, 'no refunds allowed');
    expect(cancel.status).toBe(403);
  });

  it('minimum payable rule still blocks below-minimum orders for any installment', async () => {
    const { buyer, orderId } = await freshOrder(9999);
    const res = await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 5000,
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('minimum');
  });

  it('payments view lists installments and their refunds', async () => {
    const { admin, buyer, orderId } = await freshOrder();
    await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 100000,
    });
    await pay(buyer.token, orderId, {
      method: 'paypal',
      paypalEmail: 'payer@paypal.test',
      amountKopecks: 200000,
    });
    await cancelOrder(admin.token, orderId, 'view test');

    const support = await register('support@shop.test', 'support');
    const view = await request(app).get('/api/payments').set(auth(support.token));
    expect(view.status).toBe(200);
    expect(view.body.payments).toHaveLength(2);
    expect(view.body.payments[0]).toMatchObject({
      orderId,
      method: 'card',
      amountKopecks: 100000,
      orderStatus: 'cancelled',
    });
    expect(view.body.payments[0].refundTransactionId).toMatch(/^re_/);
    expect(view.body.payments[1]).toMatchObject({
      orderId,
      method: 'paypal',
      amountKopecks: 200000,
      orderStatus: 'cancelled',
    });
    expect(view.body.payments[1].refundTransactionId).toMatch(/^pp_re_/);
  });
});

describe('regional access', () => {
  async function orderInRegion(region: string) {
    const admin = await register('admin@shop.test', 'admin', region);
    const buyer = await register('buyer@shop.test', 'buyer', region);
    const p = await createProduct(admin.token, 'Regional', 250000, 10);
    await addToCart(buyer.token, p.id, 1);
    const res = await checkout(buyer.token, undefined, region);
    expect(res.status).toBe(201);
    const orderId = res.body.order.id as number;
    const pay = await request(app)
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyer.token))
      .send({ cardNumber: GOOD_CARD });
    expect(pay.status).toBe(200);
    return { admin, buyer, product: p, orderId };
  }

  it('registration requires a region and exposes it', async () => {
    const noRegion = await request(app)
      .post('/api/auth/register')
      .send({ email: 'noregion@shop.test', password: 'secret123' });
    expect(noRegion.status).toBe(400);

    const reg = await request(app)
      .post('/api/auth/register')
      .send({ email: 'spb@shop.test', password: 'secret123', region: 'SPB' });
    expect(reg.status).toBe(201);
    expect(reg.body.user.region).toBe('SPB');

    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'spb@shop.test', password: 'secret123' });
    expect(login.body.user.region).toBe('SPB');
  });

  it('checkout requires a delivery address with a region; order stores it', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const p = await createProduct(admin.token, 'Regional', 250000, 10);
    await addToCart(buyer.token, p.id, 1);

    const noAddress = await request(app).post('/api/orders').set(auth(buyer.token)).send({});
    expect(noAddress.status).toBe(400);
    const noRegion = await request(app)
      .post('/api/orders')
      .set(auth(buyer.token))
      .send({ deliveryAddress: { city: 'Nowhere' } });
    expect(noRegion.status).toBe(400);

    const ok = await checkout(buyer.token, undefined, 'Kazan');
    expect(ok.status).toBe(201);
    expect(ok.body.order.deliveryRegion).toBe('Kazan');
    expect(ok.body.order.deliveryAddress).toEqual({
      region: 'Kazan',
      city: 'Kazan',
      street: 'Main 1',
    });
    expect(await getStock(p.id)).toBe(9);
  });

  it('manager sees and cancels only own-region orders', async () => {
    const msk = await orderInRegion('Moscow');
    const managerMsk = await register('manager-m@shop.test', 'manager', 'Moscow');
    const managerSpb = await register('manager-s@shop.test', 'manager', 'SPB');

    const listMsk = await request(app).get('/api/orders').set(auth(managerMsk.token));
    expect(listMsk.body.orders.map((o: { id: number }) => o.id)).toEqual([msk.orderId]);
    const listSpb = await request(app).get('/api/orders').set(auth(managerSpb.token));
    expect(listSpb.body.orders).toEqual([]);

    const foreignDetail = await request(app)
      .get(`/api/orders/${msk.orderId}`)
      .set(auth(managerSpb.token));
    expect(foreignDetail.status).toBe(404);
    const foreignCancel = await cancelOrder(managerSpb.token, msk.orderId, 'foreign');
    expect(foreignCancel.status).toBe(404);
    expect(await getStock(msk.product.id)).toBe(9);

    const ownCancel = await cancelOrder(managerMsk.token, msk.orderId, 'regional manager');
    expect(ownCancel.status).toBe(200);
    expect(ownCancel.body.order.payments[0].refundTransactionId).toMatch(/^re_/);
    expect(await getStock(msk.product.id)).toBe(10);
  });

  it('admin sees, cancels and delivers only own-region orders', async () => {
    const msk = await orderInRegion('Moscow');
    const adminSpb = await register('admin-s@shop.test', 'admin', 'SPB');

    const list = await request(app).get('/api/orders').set(auth(adminSpb.token));
    expect(list.body.orders).toEqual([]);
    const detail = await request(app)
      .get(`/api/orders/${msk.orderId}`)
      .set(auth(adminSpb.token));
    expect(detail.status).toBe(404);
    const cancel = await cancelOrder(adminSpb.token, msk.orderId, 'foreign admin');
    expect(cancel.status).toBe(404);
    const deliver = await request(app)
      .post(`/api/orders/${msk.orderId}/deliver`)
      .set(auth(adminSpb.token));
    expect(deliver.status).toBe(404);
    expect(await getStock(msk.product.id)).toBe(9);

    const ownDeliver = await request(app)
      .post(`/api/orders/${msk.orderId}/deliver`)
      .set(auth(msk.admin.token));
    expect(ownDeliver.status).toBe(200);
  });

  it('foreign-region staff cannot start assembly', async () => {
    const { orderId } = await orderInRegion('Moscow');
    const managerSpb = await register('manager-s@shop.test', 'manager', 'SPB');
    const res = await request(app)
      .post(`/api/orders/${orderId}/start-assembly`)
      .set(auth(managerSpb.token));
    expect(res.status).toBe(404);
  });

  it('support sees payments only for own-region orders', async () => {
    const msk = await orderInRegion('Moscow');
    const supportMsk = await register('support-m@shop.test', 'support', 'Moscow');
    const supportSpb = await register('support-s@shop.test', 'support', 'SPB');

    const viewMsk = await request(app).get('/api/payments').set(auth(supportMsk.token));
    expect(viewMsk.status).toBe(200);
    expect(viewMsk.body.payments).toHaveLength(1);
    expect(viewMsk.body.payments[0].orderId).toBe(msk.orderId);

    const viewSpb = await request(app).get('/api/payments').set(auth(supportSpb.token));
    expect(viewSpb.status).toBe(200);
    expect(viewSpb.body.payments).toEqual([]);
  });

  it('buyer sees own order regardless of delivery region', async () => {
    const admin = await register('admin@shop.test', 'admin', 'Moscow');
    const buyer = await register('buyer@shop.test', 'buyer', 'Moscow');
    const p = await createProduct(admin.token, 'Regional', 250000, 10);
    await addToCart(buyer.token, p.id, 1);
    const res = await checkout(buyer.token, undefined, 'SPB');
    expect(res.status).toBe(201);

    const own = await request(app).get('/api/orders').set(auth(buyer.token));
    expect(own.body.orders.map((o: { id: number }) => o.id)).toEqual([res.body.order.id]);

    const managerMsk = await register('manager-m@shop.test', 'manager', 'Moscow');
    const managerSpb = await register('manager-s@shop.test', 'manager', 'SPB');
    const listMsk = await request(app).get('/api/orders').set(auth(managerMsk.token));
    expect(listMsk.body.orders).toEqual([]);
    const listSpb = await request(app).get('/api/orders').set(auth(managerSpb.token));
    expect(listSpb.body.orders.map((o: { id: number }) => o.id)).toEqual([res.body.order.id]);
  });
});

describe('item refunds', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Order: A 300000 x1 + B 150000 x2 -> subtotal 600000, 10% discount, total 540000.
  async function twoItemOrder() {
    const admin = await register('admin@shop.test', 'admin');
    const buyer = await register('buyer@shop.test');
    const a = await createProduct(admin.token, 'Item A', 300000, 10);
    const b = await createProduct(admin.token, 'Item B', 150000, 10);
    await addToCart(buyer.token, a.id, 1);
    await addToCart(buyer.token, b.id, 2);
    const res = await checkout(buyer.token);
    expect(res.status).toBe(201);
    expect(res.body.order.totalKopecks).toBe(540000);
    return { admin, buyer, a, b, orderId: res.body.order.id as number };
  }

  function pay(token: string, orderId: number, body: Record<string, unknown>) {
    return request(app).post(`/api/orders/${orderId}/pay`).set(auth(token)).send(body);
  }

  function refund(token: string, orderId: number, body: Record<string, unknown>) {
    return request(app).post(`/api/orders/${orderId}/refund`).set(auth(token)).send(body);
  }

  it('manager refunds one item without cancelling; amount respects the order discount', async () => {
    const refundSpy = vi.spyOn(payments, 'refundCard');
    const { admin, buyer, a, b, orderId } = await twoItemOrder();
    const paid = await pay(buyer.token, orderId, { method: 'card', cardNumber: GOOD_CARD });
    expect(paid.status).toBe(200);

    const res = await refund(admin.token, orderId, {
      items: [{ productId: a.id, quantity: 1 }],
      reason: 'defective item',
    });
    expect(res.status).toBe(201);
    expect(res.body.refund.amountKopecks).toBe(270000); // 300000 * 540000 / 600000
    expect(res.body.refund.reason).toBe('defective item');
    expect(res.body.refund.items).toEqual([
      { productId: a.id, quantity: 1, amountKopecks: 270000 },
    ]);
    expect(res.body.order.status).toBe('paid'); // not cancelled
    expect(await getStock(a.id)).toBe(10);
    expect(await getStock(b.id)).toBe(8);

    const itemA = res.body.order.items.find((i: { productId: number }) => i.productId === a.id);
    expect(itemA.refundedQuantity).toBe(1);
    expect(res.body.order.payments[0].refundedKopecks).toBe(270000);
    expect(refundSpy).toHaveBeenCalledWith(
      res.body.order.payments[0].transactionId,
      270000,
      'RUB',
      'defective item'
    );
    expect(res.body.refund.allocations).toHaveLength(1);
    expect(res.body.refund.allocations[0].amountKopecks).toBe(270000);
    expect(res.body.refund.allocations[0].providerRefundId).toMatch(/^re_/);
  });

  it('multiple refunds per order, together not exceeding the paid amount', async () => {
    const { admin, buyer, a, b, orderId } = await twoItemOrder();
    await pay(buyer.token, orderId, { method: 'card', cardNumber: GOOD_CARD });

    const first = await refund(admin.token, orderId, {
      items: [{ productId: a.id, quantity: 1 }],
      reason: 'first return',
    });
    expect(first.status).toBe(201);
    const second = await refund(admin.token, orderId, {
      items: [{ productId: b.id, quantity: 2 }],
      reason: 'second return',
    });
    expect(second.status).toBe(201);
    expect(second.body.refund.amountKopecks).toBe(270000);
    expect(second.body.order.refunds).toHaveLength(2);
    expect(second.body.order.payments[0].refundedKopecks).toBe(540000);
    expect(second.body.order.status).toBe('paid');
    expect(await getStock(b.id)).toBe(10);

    const again = await refund(admin.token, orderId, {
      items: [{ productId: b.id, quantity: 1 }],
      reason: 'too much',
    });
    expect(again.status).toBe(409);
  });

  it('refund is distributed across several payments of different methods', async () => {
    const cardSpy = vi.spyOn(payments, 'refundCard');
    const paypalSpy = vi.spyOn(paypal, 'refundCapturedPayment');
    const { admin, buyer, a, b, orderId } = await twoItemOrder();
    await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 100000,
    });
    await pay(buyer.token, orderId, {
      method: 'paypal',
      paypalEmail: 'payer@paypal.test',
      amountKopecks: 440000,
    });

    const first = await refund(admin.token, orderId, {
      items: [{ productId: a.id, quantity: 1 }],
      reason: 'split return',
    });
    expect(first.status).toBe(201);
    expect(first.body.refund.amountKopecks).toBe(270000);
    const [p1, p2] = first.body.order.payments;
    expect(first.body.refund.allocations).toEqual([
      { paymentId: p1.id, amountKopecks: 100000, providerRefundId: expect.stringMatching(/^re_/) },
      { paymentId: p2.id, amountKopecks: 170000, providerRefundId: expect.stringMatching(/^pp_re_/) },
    ]);
    expect(cardSpy).toHaveBeenCalledWith(p1.transactionId, 100000, 'RUB', 'split return');
    expect(paypalSpy).toHaveBeenCalledWith(p2.transactionId, 170000, 'RUB', 'split return');
    expect(p1.refundedKopecks).toBe(100000);
    expect(p2.refundedKopecks).toBe(170000);

    const second = await refund(admin.token, orderId, {
      items: [{ productId: b.id, quantity: 2 }],
      reason: 'rest return',
    });
    expect(second.status).toBe(201);
    expect(second.body.refund.allocations).toEqual([
      {
        paymentId: p2.id,
        amountKopecks: 270000,
        providerRefundId: expect.stringMatching(/^pp_re_/),
      },
    ]);
    expect(second.body.order.payments[1].refundedKopecks).toBe(440000);
  });

  it('total refunds cannot exceed what was actually paid', async () => {
    const { admin, buyer, a, b, orderId } = await twoItemOrder();
    await pay(buyer.token, orderId, {
      method: 'card',
      cardNumber: GOOD_CARD,
      amountKopecks: 270000,
    }); // partially paid, still pending

    const first = await refund(admin.token, orderId, {
      items: [{ productId: a.id, quantity: 1 }],
      reason: 'within paid',
    });
    expect(first.status).toBe(201);

    const over = await refund(admin.token, orderId, {
      items: [{ productId: b.id, quantity: 1 }],
      reason: 'beyond paid',
    });
    expect(over.status).toBe(409);
    expect(over.body.error).toContain('exceeds');
    expect(await getStock(b.id)).toBe(8);
    const view = await request(app).get(`/api/orders/${orderId}`).set(auth(buyer.token));
    const itemB = view.body.order.items.find((i: { productId: number }) => i.productId === b.id);
    expect(itemB.refundedQuantity).toBe(0);
  });

  it('validates refund input and item quantities', async () => {
    const { admin, buyer, a, orderId } = await twoItemOrder();
    await pay(buyer.token, orderId, { method: 'card', cardNumber: GOOD_CARD });

    expect((await refund(admin.token, orderId, { items: [], reason: 'x' })).status).toBe(400);
    expect((await refund(admin.token, orderId, { items: [{ productId: a.id, quantity: 1 }] })).status).toBe(400);
    expect(
      (await refund(admin.token, orderId, { items: [{ productId: a.id, quantity: 0 }], reason: 'x' })).status
    ).toBe(400);
    expect(
      (await refund(admin.token, orderId, { items: [{ productId: 9999, quantity: 1 }], reason: 'x' })).status
    ).toBe(400);
    expect(
      (await refund(admin.token, orderId, { items: [{ productId: a.id, quantity: 2 }], reason: 'x' })).status
    ).toBe(409);
    expect(
      (await refund(admin.token, orderId, {
        items: [
          { productId: a.id, quantity: 1 },
          { productId: a.id, quantity: 1 },
        ],
        reason: 'x',
      })).status
    ).toBe(400);
  });

  it('only manager/admin of the order region can refund', async () => {
    const { buyer, a, orderId } = await twoItemOrder();
    await pay(buyer.token, orderId, { method: 'card', cardNumber: GOOD_CARD });
    const support = await register('support@shop.test', 'support');
    const foreignManager = await register('manager-s@shop.test', 'manager', 'SPB');

    const asBuyer = await refund(buyer.token, orderId, {
      items: [{ productId: a.id, quantity: 1 }],
      reason: 'self-service',
    });
    expect(asBuyer.status).toBe(403);
    const asSupport = await refund(support.token, orderId, {
      items: [{ productId: a.id, quantity: 1 }],
      reason: 'support try',
    });
    expect(asSupport.status).toBe(403);
    const asForeign = await refund(foreignManager.token, orderId, {
      items: [{ productId: a.id, quantity: 1 }],
      reason: 'foreign',
    });
    expect(asForeign.status).toBe(404);
    expect(await getStock(a.id)).toBe(9);
  });

  it('cancellation after item refunds returns only the unrefunded remainder', async () => {
    const refundSpy = vi.spyOn(payments, 'refundCard');
    const { admin, buyer, a, b, orderId } = await twoItemOrder();
    const paid = await pay(buyer.token, orderId, { method: 'card', cardNumber: GOOD_CARD });
    await refund(admin.token, orderId, {
      items: [{ productId: a.id, quantity: 1 }],
      reason: 'item return',
    });
    expect(await getStock(a.id)).toBe(10);

    const cancel = await cancelOrder(admin.token, orderId, 'cancel after partial refund');
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('cancelled');
    expect(refundSpy).toHaveBeenLastCalledWith(
      paid.body.order.payments[0].transactionId,
      270000, // 540000 paid minus 270000 already refunded
      'RUB',
      'cancel after partial refund'
    );
    expect(cancel.body.order.payments[0].refundedKopecks).toBe(540000);
    expect(await getStock(a.id)).toBe(10); // not restored twice
    expect(await getStock(b.id)).toBe(10);
    const notifications = await getNotifications(orderId);
    expect(notifications[0].message).toContain('270000');
  });

  it('delivered orders can still be refunded; cancelled cannot', async () => {
    const { admin, buyer, a, orderId } = await twoItemOrder();
    await pay(buyer.token, orderId, { method: 'card', cardNumber: GOOD_CARD });
    await request(app).post(`/api/orders/${orderId}/deliver`).set(auth(admin.token));

    const res = await refund(admin.token, orderId, {
      items: [{ productId: a.id, quantity: 1 }],
      reason: 'post-delivery return',
    });
    expect(res.status).toBe(201);
    expect(res.body.order.status).toBe('delivered');

    const fresh = await twoItemOrderFresh(admin.token);
    await cancelOrder(admin.token, fresh.orderId, 'cancel first');
    const cancelledRefund = await refund(admin.token, fresh.orderId, {
      items: [{ productId: fresh.productId, quantity: 1 }],
      reason: 'after cancel',
    });
    expect(cancelledRefund.status).toBe(409);
  });

  async function twoItemOrderFresh(adminToken: string) {
    const buyer2 = await register('buyer2@shop.test');
    const p = await createProduct(adminToken, 'Fresh', 300000, 10);
    await addToCart(buyer2.token, p.id, 1);
    const { body } = await checkout(buyer2.token);
    return { orderId: body.order.id as number, productId: p.id };
  }
});

describe('order visibility', () => {
  it('buyer sees only own orders, admin sees all', async () => {
    const admin = await register('admin@shop.test', 'admin');
    const a = await register('a@shop.test');
    const b = await register('b@shop.test');
    const p = await createProduct(admin.token, 'Lamp', 40000, 10);
    await addToCart(a.token, p.id, 1);
    await addToCart(b.token, p.id, 2);
    const orderA = (await checkout(a.token)).body.order;
    const orderB = (await checkout(b.token)).body.order;

    const listA = await request(app).get('/api/orders').set(auth(a.token));
    expect(listA.status).toBe(200);
    expect(listA.body.orders.map((o: { id: number }) => o.id)).toEqual([orderA.id]);

    const listAdmin = await request(app).get('/api/orders').set(auth(admin.token));
    expect(listAdmin.body.orders.map((o: { id: number }) => o.id).sort()).toEqual(
      [orderA.id, orderB.id].sort()
    );

    const foreign = await request(app)
      .get(`/api/orders/${orderB.id}`)
      .set(auth(a.token));
    expect(foreign.status).toBe(404);

    const own = await request(app).get(`/api/orders/${orderA.id}`).set(auth(a.token));
    expect(own.status).toBe(200);

    const adminView = await request(app)
      .get(`/api/orders/${orderB.id}`)
      .set(auth(admin.token));
    expect(adminView.status).toBe(200);
  });

  it("buyer cannot pay or cancel someone else's order", async () => {
    const admin = await register('admin@shop.test', 'admin');
    const a = await register('a@shop.test');
    const b = await register('b@shop.test');
    const p = await createProduct(admin.token, 'Lamp', 40000, 10);
    await addToCart(a.token, p.id, 1);
    const orderA = (await checkout(a.token)).body.order;

    const pay = await request(app)
      .post(`/api/orders/${orderA.id}/pay`)
      .set(auth(b.token))
      .send({ cardNumber: GOOD_CARD });
    expect(pay.status).toBe(404);

    const cancel = await cancelOrder(b.token, orderA.id);
    expect(cancel.status).toBe(404);
    expect(await getStock(p.id)).toBe(9);
  });
});