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
      .expect(200);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ cardNumber: GOOD_CARD })
      .expect(409);
  });

  it('cannot cancel a paid order and stock stays deducted', async () => {
    const { product, order } = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ cardNumber: GOOD_CARD })
      .expect(200);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(409);
    expect(await getStock(ctx.db, product.id)).toBe(8);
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
});
