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

let ctx: TestContext;
let admin: { token: string; userId: string };
let buyer: { token: string; userId: string };

beforeAll(async () => {
  ctx = await setupTestApp();
});

afterAll(async () => {
  await ctx.db.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
  admin = await registerUser(ctx.app, 'admin@example.com', 'admin');
  buyer = await registerUser(ctx.app, 'buyer@example.com');
});

describe('cart', () => {
  it('adds items and computes total in kopecks', async () => {
    const p1 = await createProduct(ctx.app, admin.token, { name: 'A', priceKopecks: 10000, stock: 10 });
    const p2 = await createProduct(ctx.app, admin.token, { name: 'B', priceKopecks: 25050, stock: 10 });
    await addToCart(ctx.app, buyer.token, p1.id, 2);
    await addToCart(ctx.app, buyer.token, p2.id, 1);

    const res = await request(ctx.app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.totalKopecks).toBe(2 * 10000 + 25050);
  });

  it('merges quantity when the same product is added twice', async () => {
    const p = await createProduct(ctx.app, admin.token, { name: 'A', priceKopecks: 100, stock: 10 });
    await addToCart(ctx.app, buyer.token, p.id, 2);
    await addToCart(ctx.app, buyer.token, p.id, 3);
    const res = await request(ctx.app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].quantity).toBe(5);
  });

  it('updates and removes items', async () => {
    const p = await createProduct(ctx.app, admin.token, { name: 'A', priceKopecks: 100, stock: 10 });
    await addToCart(ctx.app, buyer.token, p.id, 2);
    await request(ctx.app)
      .patch(`/api/cart/items/${p.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ quantity: 7 })
      .expect(200);
    let res = await request(ctx.app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(res.body.items[0].quantity).toBe(7);

    await request(ctx.app)
      .delete(`/api/cart/items/${p.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(204);
    res = await request(ctx.app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(res.body.items).toHaveLength(0);
    expect(res.body.totalKopecks).toBe(0);
  });

  it('rejects unknown product and invalid quantity', async () => {
    await request(ctx.app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ productId: '00000000-0000-0000-0000-000000000000', quantity: 1 })
      .expect(404);
    const p = await createProduct(ctx.app, admin.token, { name: 'A', priceKopecks: 100, stock: 10 });
    await request(ctx.app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ productId: p.id, quantity: 0 })
      .expect(400);
  });
});

describe('checkout', () => {
  it('creates a pending order, deducts stock and empties the cart', async () => {
    const p1 = await createProduct(ctx.app, admin.token, { name: 'A', priceKopecks: 10000, stock: 10 });
    const p2 = await createProduct(ctx.app, admin.token, { name: 'B', priceKopecks: 500, stock: 3 });
    await addToCart(ctx.app, buyer.token, p1.id, 2);
    await addToCart(ctx.app, buyer.token, p2.id, 3);

    const order = await checkout(ctx.app, buyer.token);
    expect(order.status).toBe('pending');
    expect(order.userId).toBe(buyer.userId);
    expect(order.totalKopecks).toBe(2 * 10000 + 3 * 500);
    expect(order.items).toHaveLength(2);
    expect(order.items.find((i: { productId: string }) => i.productId === p1.id)).toMatchObject({
      productName: 'A',
      priceKopecks: 10000,
      quantity: 2,
    });

    expect(await getStock(ctx.db, p1.id)).toBe(8);
    expect(await getStock(ctx.db, p2.id)).toBe(0);

    const cart = await request(ctx.app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(cart.body.items).toHaveLength(0);
  });

  it('rejects checkout with an empty cart', async () => {
    await request(ctx.app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ deliveryAddress: { region: 'RU-MOW' } })
      .expect(400);
  });

  it('rejects checkout when stock is insufficient and keeps stock unchanged', async () => {
    const p = await createProduct(ctx.app, admin.token, { name: 'A', priceKopecks: 100, stock: 1 });
    await addToCart(ctx.app, buyer.token, p.id, 2);
    await request(ctx.app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ deliveryAddress: { region: 'RU-MOW' } })
      .expect(409);
    expect(await getStock(ctx.db, p.id)).toBe(1);
  });

  it('rolls back all stock deductions when one item is insufficient', async () => {
    const ok = await createProduct(ctx.app, admin.token, { name: 'OK', priceKopecks: 100, stock: 5 });
    const scarce = await createProduct(ctx.app, admin.token, { name: 'Scarce', priceKopecks: 100, stock: 1 });
    await addToCart(ctx.app, buyer.token, ok.id, 2);
    await addToCart(ctx.app, buyer.token, scarce.id, 2);

    await request(ctx.app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ deliveryAddress: { region: 'RU-MOW' } })
      .expect(409);
    expect(await getStock(ctx.db, ok.id)).toBe(5);
    expect(await getStock(ctx.db, scarce.id)).toBe(1);

    const orders = await request(ctx.app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(orders.body.orders).toHaveLength(0);
  });
});

describe('cancellation', () => {
  it('cancels a pending order and restores stock', async () => {
    const p = await createProduct(ctx.app, admin.token, { name: 'A', priceKopecks: 100, stock: 10 });
    await addToCart(ctx.app, buyer.token, p.id, 4);
    const order = await checkout(ctx.app, buyer.token);
    expect(await getStock(ctx.db, p.id)).toBe(6);

    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(await getStock(ctx.db, p.id)).toBe(10);

    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(409);
    expect(await getStock(ctx.db, p.id)).toBe(10);
  });

  it("cannot cancel another user's order", async () => {
    const other = await registerUser(ctx.app, 'other@example.com');
    const p = await createProduct(ctx.app, admin.token, { name: 'A', priceKopecks: 100, stock: 10 });
    await addToCart(ctx.app, buyer.token, p.id, 1);
    const order = await checkout(ctx.app, buyer.token);

    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({ reason: 'changed my mind' })
      .expect(403);
    expect(await getStock(ctx.db, p.id)).toBe(9);
  });
});

describe('order visibility', () => {
  it('buyer sees only own orders, admin sees all', async () => {
    const other = await registerUser(ctx.app, 'other@example.com');
    const p = await createProduct(ctx.app, admin.token, { name: 'A', priceKopecks: 100, stock: 100 });

    await addToCart(ctx.app, buyer.token, p.id, 1);
    const buyerOrder = await checkout(ctx.app, buyer.token);
    await addToCart(ctx.app, other.token, p.id, 2);
    const otherOrder = await checkout(ctx.app, other.token);

    const buyerList = await request(ctx.app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(buyerList.body.orders.map((o: { id: string }) => o.id)).toEqual([buyerOrder.id]);

    const adminList = await request(ctx.app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    expect(adminList.body.orders.map((o: { id: string }) => o.id).sort()).toEqual(
      [buyerOrder.id, otherOrder.id].sort(),
    );

    await request(ctx.app)
      .get(`/api/orders/${otherOrder.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(403);
    await request(ctx.app)
      .get(`/api/orders/${otherOrder.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    await request(ctx.app)
      .get(`/api/orders/${buyerOrder.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
  });
});
