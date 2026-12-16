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
const DECLINED_CARD = '4000000000000002';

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

async function makeOrder(priceKopecks = 15000, stock = 10, quantity = 2) {
  const product = await createProduct(ctx.app, admin.token, { name: 'Item', priceKopecks, stock });
  await addToCart(ctx.app, buyer.token, product.id, quantity);
  const order = await checkout(ctx.app, buyer.token);
  return { product, order };
}

describe('card payment (stub gateway)', () => {
  it('pays a pending order and marks it paid', async () => {
    const { product, order } = await makeOrder();
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ cardNumber: GOOD_CARD })
      .expect(200);

    expect(res.body.orderStatus).toBe('paid');
    expect(res.body.payment).toMatchObject({
      orderId: order.id,
      method: 'card',
      amountKopecks: order.totalKopecks,
      status: 'succeeded',
    });

    const got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.status).toBe('paid');
    expect(await getStock(ctx.db, product.id)).toBe(8);
  });

  it('declined card keeps the order pending and allows retry', async () => {
    const { order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ cardNumber: DECLINED_CARD })
      .expect(402);

    let got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.status).toBe('pending');

    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ cardNumber: GOOD_CARD })
      .expect(200);
    got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.status).toBe('paid');

    const { rows } = await ctx.db.query<{ status: string }>(
      'SELECT status FROM payments WHERE order_id = $1 ORDER BY created_at, id',
      [order.id],
    );
    expect(rows.map((r) => r.status)).toEqual(['declined', 'succeeded']);
  });

  it('cannot pay an already paid order', async () => {
    const { order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ cardNumber: GOOD_CARD })
      .expect(200);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ cardNumber: GOOD_CARD })
      .expect(409);
  });

  it('cannot pay a cancelled order', async () => {
    const { order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ cardNumber: GOOD_CARD })
      .expect(409);
  });

  it('cancelling a paid order refunds the payment and restores stock', async () => {
    const { product, order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ cardNumber: GOOD_CARD })
      .expect(200);
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refundedKopecks).toBe(order.totalKopecks);
    expect(await getStock(ctx.db, product.id)).toBe(10);

    const { rows } = await ctx.db.query<{ status: string }>(
      'SELECT r.status FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1',
      [order.id],
    );
    expect(rows).toEqual([{ status: 'succeeded' }]);
  });

  it('validates card number', async () => {
    const { order } = await makeOrder();
    for (const cardNumber of ['1234', 'abcdabcdabcdabcd', 4111111111111111, undefined]) {
      await request(ctx.app)
        .post(`/api/orders/${order.id}/pay`)
        .set('Authorization', `Bearer ${buyer.token}`)
        .send({ cardNumber })
        .expect(400);
    }
  });

  it("cannot pay another user's order", async () => {
    const other = await registerUser(ctx.app, 'other@example.com');
    const { order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({ cardNumber: GOOD_CARD })
      .expect(403);
  });

  it('accepts an explicit card method', async () => {
    const { order } = await makeOrder();
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(200);
    expect(res.body.payment.method).toBe('card');
  });
});

describe('paypal payment (stub gateway)', () => {
  it('buyer pays via paypal and the order becomes paid', async () => {
    const { product, order } = await makeOrder();
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'paypal', payerId: 'PAYER-OK-123' })
      .expect(200);

    expect(res.body.orderStatus).toBe('paid');
    expect(res.body.payment).toMatchObject({
      orderId: order.id,
      method: 'paypal',
      amountKopecks: order.totalKopecks,
      status: 'succeeded',
    });

    const got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.status).toBe('paid');
    expect(await getStock(ctx.db, product.id)).toBe(8);
  });

  it('declined paypal payer keeps the order pending and allows retry', async () => {
    const { order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'paypal', payerId: 'DECLINED' })
      .expect(402);

    const got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.status).toBe('pending');

    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'paypal', payerId: 'PAYER-OK-123' })
      .expect(200);
  });

  it('buyer can switch method: declined card then successful paypal', async () => {
    const { order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: DECLINED_CARD })
      .expect(402);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'paypal', payerId: 'PAYER-OK-123' })
      .expect(200);

    const { rows } = await ctx.db.query<{ method: string; status: string }>(
      'SELECT method, status FROM payments WHERE order_id = $1 ORDER BY created_at, id',
      [order.id],
    );
    expect(rows).toEqual([
      { method: 'card', status: 'declined' },
      { method: 'paypal', status: 'succeeded' },
    ]);
  });

  it('rejects unknown method and missing payerId', async () => {
    const { order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'crypto', payerId: 'PAYER-OK-123' })
      .expect(400);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'paypal' })
      .expect(400);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'paypal', payerId: '   ' })
      .expect(400);

    const got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.status).toBe('pending');
  });

  it('cannot pay an already paid order via paypal', async () => {
    const { order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'paypal', payerId: 'PAYER-OK-123' })
      .expect(200);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'paypal', payerId: 'PAYER-OK-123' })
      .expect(409);
  });

  it("cannot pay another user's order via paypal", async () => {
    const other = await registerUser(ctx.app, 'other@example.com');
    const { order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({ method: 'paypal', payerId: 'PAYER-OK-123' })
      .expect(403);
  });
});
