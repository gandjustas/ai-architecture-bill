import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addToCart,
  checkout,
  createProduct,
  getStock,
  registerUser,
  setupTestApp,
  TestContext,
  truncateAll,
} from './helpers';

const GOOD_CARD = '4111111111111111';

let ctx: TestContext;
let admin: { token: string; userId: string };
let manager: { token: string; userId: string };
let support: { token: string; userId: string };
let buyer: { token: string; userId: string };
let other: { token: string; userId: string };
let productId: string;

beforeAll(async () => {
  ctx = await setupTestApp();
});

afterAll(async () => {
  await ctx.db.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
  admin = await registerUser(ctx.app, 'admin@example.com', 'admin');
  manager = await registerUser(ctx.app, 'manager@example.com', 'manager');
  support = await registerUser(ctx.app, 'support@example.com', 'support');
  buyer = await registerUser(ctx.app, 'buyer@example.com');
  other = await registerUser(ctx.app, 'other@example.com');
  const product = await createProduct(ctx.app, admin.token, { name: 'Item', priceKopecks: 10000, stock: 100 });
  productId = product.id;
});

async function makeOrder(user: { token: string }, quantity = 1) {
  await addToCart(ctx.app, user.token, productId, quantity);
  return checkout(ctx.app, user.token);
}

async function payOrder(user: { token: string }, orderId: string) {
  await request(ctx.app)
    .post(`/api/orders/${orderId}/pay`)
    .set('Authorization', `Bearer ${user.token}`)
    .send({ method: 'card', cardNumber: GOOD_CARD })
    .expect(200);
}

describe('role registration', () => {
  it('accepts manager and support roles', async () => {
    expect(manager.userId).toBeTruthy();
    expect(support.userId).toBeTruthy();
    const res = await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'm2@example.com', password: 'password123', role: 'manager', region: 'RU-MOW' })
      .expect(201);
    expect(res.body.user.role).toBe('manager');
  });
});

describe('order visibility by role', () => {
  it('customer sees only own orders; manager, support and admin see all', async () => {
    const buyerOrder = await makeOrder(buyer);
    const otherOrder = await makeOrder(other);
    const allIds = [buyerOrder.id, otherOrder.id].sort();

    const buyerList = await request(ctx.app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(buyerList.body.orders.map((o: { id: string }) => o.id)).toEqual([buyerOrder.id]);

    for (const staff of [manager, support, admin]) {
      const list = await request(ctx.app)
        .get('/api/orders')
        .set('Authorization', `Bearer ${staff.token}`)
        .expect(200);
      expect(list.body.orders.map((o: { id: string }) => o.id).sort()).toEqual(allIds);
    }
  });

  it('manager and support can read any single order, customer cannot', async () => {
    const order = await makeOrder(buyer);
    for (const staff of [manager, support, admin]) {
      await request(ctx.app)
        .get(`/api/orders/${order.id}`)
        .set('Authorization', `Bearer ${staff.token}`)
        .expect(200);
    }
    await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${other.token}`)
      .expect(403);
  });
});

describe('cancellation rights', () => {
  it('admin cancels a foreign pending order and stock is restored', async () => {
    const order = await makeOrder(buyer, 3);
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refundedKopecks).toBe(0);
    expect(await getStock(ctx.db, productId)).toBe(100);
  });

  it('admin cancels a foreign paid order with refund', async () => {
    const order = await makeOrder(buyer, 2);
    await payOrder(buyer, order.id);
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refundedKopecks).toBe(order.totalKopecks);
    expect(await getStock(ctx.db, productId)).toBe(100);
    const { rows } = await ctx.db.query('SELECT * FROM refunds');
    expect(rows).toHaveLength(1);
  });

  it('manager cannot cancel a foreign order', async () => {
    const order = await makeOrder(buyer, 2);
    await payOrder(buyer, order.id);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ reason: 'changed my mind' })
      .expect(403);
    expect(await getStock(ctx.db, productId)).toBe(98);
    const { rows } = await ctx.db.query('SELECT * FROM refunds');
    expect(rows).toHaveLength(0);
  });

  it('support cannot cancel a foreign order (no refund possible)', async () => {
    const order = await makeOrder(buyer, 2);
    await payOrder(buyer, order.id);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${support.token}`)
      .send({ reason: 'changed my mind' })
      .expect(403);
    expect(await getStock(ctx.db, productId)).toBe(98);
    const { rows } = await ctx.db.query('SELECT * FROM refunds');
    expect(rows).toHaveLength(0);
  });

  it('customer still cannot cancel a foreign order', async () => {
    const order = await makeOrder(buyer);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({ reason: 'changed my mind' })
      .expect(403);
  });
});

describe('payments visibility', () => {
  it('support views payments of any order', async () => {
    const order = await makeOrder(buyer);
    await payOrder(buyer, order.id);
    const res = await request(ctx.app)
      .get(`/api/orders/${order.id}/payments`)
      .set('Authorization', `Bearer ${support.token}`)
      .expect(200);
    expect(res.body.payments).toHaveLength(1);
    expect(res.body.payments[0]).toMatchObject({
      orderId: order.id,
      method: 'card',
      status: 'succeeded',
      amountKopecks: order.totalKopecks,
    });
  });

  it('admin and the owner can view payments; manager and foreign customer cannot', async () => {
    const order = await makeOrder(buyer);
    await payOrder(buyer, order.id);
    for (const allowed of [admin, buyer]) {
      await request(ctx.app)
        .get(`/api/orders/${order.id}/payments`)
        .set('Authorization', `Bearer ${allowed.token}`)
        .expect(200);
    }
    for (const denied of [manager, other]) {
      await request(ctx.app)
        .get(`/api/orders/${order.id}/payments`)
        .set('Authorization', `Bearer ${denied.token}`)
        .expect(403);
    }
  });

  it('support cannot pay or deliver foreign orders', async () => {
    const order = await makeOrder(buyer);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${support.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(403);
    await payOrder(buyer, order.id);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/deliver`)
      .set('Authorization', `Bearer ${support.token}`)
      .expect(403);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/deliver`)
      .set('Authorization', `Bearer ${manager.token}`)
      .expect(403);
  });

  it('manager cannot create products', async () => {
    await request(ctx.app)
      .post('/api/products')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ name: 'X', priceKopecks: 100, stock: 1 })
      .expect(403);
  });
});
