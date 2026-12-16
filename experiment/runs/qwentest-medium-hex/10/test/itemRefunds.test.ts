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
let adminSpb: { token: string; userId: string };
let manager: { token: string; userId: string };
let managerSpb: { token: string; userId: string };
let support: { token: string; userId: string };
let buyer: { token: string; userId: string };
let productA: { id: string };
let productB: { id: string };

beforeAll(async () => {
  ctx = await setupTestApp();
});

afterAll(async () => {
  await ctx.db.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
  admin = await registerUser(ctx.app, 'admin@example.com', 'admin');
  adminSpb = await registerUser(ctx.app, 'admin-spb@example.com', 'admin', 'RU-SPE');
  manager = await registerUser(ctx.app, 'manager@example.com', 'manager');
  managerSpb = await registerUser(ctx.app, 'manager-spb@example.com', 'manager', 'RU-SPE');
  support = await registerUser(ctx.app, 'support@example.com', 'support');
  buyer = await registerUser(ctx.app, 'buyer@example.com');
  productA = await createProduct(ctx.app, admin.token, { name: 'A', priceKopecks: 10000, stock: 20 });
  productB = await createProduct(ctx.app, admin.token, { name: 'B', priceKopecks: 5000, stock: 20 });
});

async function makePaidOrder() {
  await addToCart(ctx.app, buyer.token, productA.id, 2);
  await addToCart(ctx.app, buyer.token, productB.id, 1);
  const order = await checkout(ctx.app, buyer.token);
  await request(ctx.app)
    .post(`/api/orders/${order.id}/pay`)
    .set('Authorization', `Bearer ${buyer.token}`)
    .send({ method: 'card', cardNumber: GOOD_CARD })
    .expect(200);
  return order;
}

function refund(orderId: string, items: unknown, token = manager.token, reason?: string) {
  const body: Record<string, unknown> = { items };
  if (reason !== undefined) body.reason = reason;
  return request(ctx.app)
    .post(`/api/orders/${orderId}/refund`)
    .set('Authorization', `Bearer ${token}`)
    .send(body);
}

describe('item refund without cancellation', () => {
  it('manager refunds part of the items: money back, stock restored, order stays paid', async () => {
    const order = await makePaidOrder();
    const res = await refund(order.id, [{ productId: productA.id, quantity: 1 }], manager.token, 'damaged item').expect(200);
    expect(res.body.refundedKopecks).toBe(10000);
    expect(res.body.items).toEqual([{ productId: productA.id, quantity: 1 }]);

    const got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.status).toBe('paid');
    const itemA = got.body.order.items.find((i: { productId: string }) => i.productId === productA.id);
    expect(itemA.refundedQuantity).toBe(1);

    expect(await getStock(ctx.db, productA.id)).toBe(19);
    expect(await getStock(ctx.db, productB.id)).toBe(19);

    const { rows } = await ctx.db.query<{ amount: string; reason: string }>(
      'SELECT amount_kopecks AS amount, reason FROM refunds',
    );
    expect(rows).toEqual([{ amount: '10000', reason: 'damaged item' }]);
  });

  it('refund amount accounts for the order discount proportionally', async () => {
    const product = await createProduct(ctx.app, admin.token, { name: 'C', priceKopecks: 300000, stock: 5 });
    await addToCart(ctx.app, buyer.token, product.id, 2);
    const order = await checkout(ctx.app, buyer.token, 'SALE20');
    expect(order.totalKopecks).toBe(480000);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(200);

    const one = await refund(order.id, [{ productId: product.id, quantity: 1 }]).expect(200);
    expect(one.body.refundedKopecks).toBe(240000);
    const rest = await refund(order.id, [{ productId: product.id, quantity: 1 }]).expect(200);
    expect(rest.body.refundedKopecks).toBe(240000);
    await refund(order.id, [{ productId: product.id, quantity: 1 }]).expect(409);
  });

  it('refunding all items at once returns exactly the discounted total', async () => {
    const product = await createProduct(ctx.app, admin.token, { name: 'C', priceKopecks: 300000, stock: 5 });
    await addToCart(ctx.app, buyer.token, product.id, 2);
    const order = await checkout(ctx.app, buyer.token, 'SALE20');
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(200);
    const res = await refund(order.id, [{ productId: product.id, quantity: 2 }]).expect(200);
    expect(res.body.refundedKopecks).toBe(480000);
  });

  it('multiple refunds are allowed but never exceed the paid amount', async () => {
    const order = await makePaidOrder();
    await refund(order.id, [{ productId: productA.id, quantity: 1 }]).expect(200);
    await refund(order.id, [{ productId: productA.id, quantity: 1 }]).expect(200);
    await refund(order.id, [{ productId: productB.id, quantity: 1 }]).expect(200);
    const { rows } = await ctx.db.query<{ total: string }>(
      "SELECT COALESCE(SUM(amount_kopecks), 0)::text AS total FROM refunds WHERE status = 'succeeded'",
    );
    expect(rows[0].total).toBe('25000');
    await refund(order.id, [{ productId: productA.id, quantity: 1 }]).expect(409);
  });

  it('with partial payment the cap is the paid sum, not the order total', async () => {
    await addToCart(ctx.app, buyer.token, productA.id, 2);
    const order = await checkout(ctx.app, buyer.token);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD, amountKopecks: 10000 })
      .expect(200);

    await refund(order.id, [{ productId: productA.id, quantity: 2 }]).expect(409);
    await refund(order.id, [{ productId: productA.id, quantity: 1 }]).expect(200);
    await refund(order.id, [{ productId: productA.id, quantity: 1 }]).expect(409);
  });

  it('refund is distributed across multiple payments via their providers', async () => {
    const product = await createProduct(ctx.app, admin.token, { name: 'D', priceKopecks: 15000, stock: 10 });
    await addToCart(ctx.app, buyer.token, product.id, 2);
    const order = await checkout(ctx.app, buyer.token);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD, amountKopecks: 10000 })
      .expect(200);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'paypal', payerId: 'PAYER-OK-123', amountKopecks: 20000 })
      .expect(200);

    const res = await refund(order.id, [{ productId: product.id, quantity: 1 }]).expect(200);
    expect(res.body.refundedKopecks).toBe(15000);

    const { rows } = await ctx.db.query<{ method: string; amount: string }>(
      `SELECT p.method, r.amount_kopecks AS amount
       FROM refunds r JOIN payments p ON p.id = r.payment_id ORDER BY p.created_at, p.id`,
    );
    expect(rows).toEqual([
      { method: 'card', amount: '10000' },
      { method: 'paypal', amount: '5000' },
    ]);
  });

  it('cancellation after an item refund returns only the remainder and restores remaining stock', async () => {
    await addToCart(ctx.app, buyer.token, productA.id, 2);
    const order = await checkout(ctx.app, buyer.token);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(200);
    await refund(order.id, [{ productId: productA.id, quantity: 1 }]).expect(200);
    expect(await getStock(ctx.db, productA.id)).toBe(19);

    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'cancel after partial refund' })
      .expect(200);
    expect(res.body.refundedKopecks).toBe(10000);
    expect(await getStock(ctx.db, productA.id)).toBe(20);
    const { rows } = await ctx.db.query<{ total: string }>(
      "SELECT SUM(amount_kopecks)::text AS total FROM refunds WHERE status = 'succeeded'",
    );
    expect(rows[0].total).toBe('20000');
  });

  it('delivered orders can still be item-refunded; cancelled orders cannot', async () => {
    const order = await makePaidOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/deliver`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    await refund(order.id, [{ productId: productB.id, quantity: 1 }]).expect(200);

    const cancelled = await makePaidOrder();
    await request(ctx.app)
      .post(`/api/orders/${cancelled.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'cancelled first' })
      .expect(200);
    await refund(cancelled.id, [{ productId: productA.id, quantity: 1 }]).expect(409);
  });

  it('unpaid order cannot be item-refunded', async () => {
    await addToCart(ctx.app, buyer.token, productA.id, 1);
    const order = await checkout(ctx.app, buyer.token);
    await refund(order.id, [{ productId: productA.id, quantity: 1 }]).expect(409);
  });
});

describe('item refund access and validation', () => {
  it('only manager/admin of the order region can refund', async () => {
    const order = await makePaidOrder();
    const items = [{ productId: productB.id, quantity: 1 }];
    for (const token of [buyer.token, support.token, managerSpb.token, adminSpb.token]) {
      await refund(order.id, items, token).expect(403);
    }
    await refund(order.id, items, admin.token).expect(200);
  });

  it('validates items input', async () => {
    const order = await makePaidOrder();
    await refund(order.id, []).expect(400);
    await refund(order.id, [{ productId: '00000000-0000-0000-0000-000000000000', quantity: 1 }]).expect(400);
    await refund(order.id, [{ productId: productA.id, quantity: 0 }]).expect(400);
    await refund(order.id, [{ productId: productA.id, quantity: -1 }]).expect(400);
    await refund(order.id, [
      { productId: productA.id, quantity: 1 },
      { productId: productA.id, quantity: 1 },
    ]).expect(400);
    await refund(order.id, [{ productId: productA.id, quantity: 3 }]).expect(409);
    const { rows } = await ctx.db.query('SELECT * FROM refunds');
    expect(rows).toHaveLength(0);
  });
});
