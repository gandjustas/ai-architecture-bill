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

async function makeOrder(totalKopecks: number, currency?: 'RUB' | 'USD' | 'EUR') {
  const product = await createProduct(ctx.app, admin.token, {
    name: 'Item',
    priceKopecks: totalKopecks,
    stock: 10,
    currency,
  });
  await addToCart(ctx.app, buyer.token, product.id, 1);
  return { product, order: await checkout(ctx.app, buyer.token) };
}

function payBody(method: 'card' | 'paypal') {
  return method === 'card' ? { method, cardNumber: GOOD_CARD } : { method, payerId: 'PAYER-OK-123' };
}

describe('minimum payable amount', () => {
  const cases: Array<{ currency: 'RUB' | 'USD' | 'EUR'; min: number }> = [
    { currency: 'RUB', min: 10000 },
    { currency: 'USD', min: 200 },
    { currency: 'EUR', min: 200 },
  ];

  for (const { currency, min } of cases) {
    for (const method of ['card', 'paypal'] as const) {
      it(`rejects ${method} payment below ${min} ${currency} minor units`, async () => {
        const { order } = await makeOrder(min - 1, currency);
        await request(ctx.app)
          .post(`/api/orders/${order.id}/pay`)
          .set('Authorization', `Bearer ${buyer.token}`)
          .send(payBody(method))
          .expect(409);

        const got = await request(ctx.app)
          .get(`/api/orders/${order.id}`)
          .set('Authorization', `Bearer ${buyer.token}`)
          .expect(200);
        expect(got.body.order.status).toBe('pending');
        const { rows } = await ctx.db.query('SELECT * FROM payments');
        expect(rows).toHaveLength(0);
      });

      it(`accepts ${method} payment at exactly ${min} ${currency} minor units`, async () => {
        const { order } = await makeOrder(min, currency);
        const res = await request(ctx.app)
          .post(`/api/orders/${order.id}/pay`)
          .set('Authorization', `Bearer ${buyer.token}`)
          .send(payBody(method))
          .expect(200);
        expect(res.body.orderStatus).toBe('paid');
        expect(res.body.payment.amountKopecks).toBe(min);
      });
    }
  }

  it('a below-minimum order can still be cancelled with stock restored', async () => {
    const { product, order } = await makeOrder(9999);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send(payBody('card'))
      .expect(409);
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refundedKopecks).toBe(0);
    expect(await getStock(ctx.db, product.id)).toBe(10);
  });

  it('the rule applies to the order total, not a single item price', async () => {
    const product = await createProduct(ctx.app, admin.token, { name: 'Cheap', priceKopecks: 6000, stock: 10 });
    await addToCart(ctx.app, buyer.token, product.id, 2);
    const order = await checkout(ctx.app, buyer.token);
    expect(order.totalKopecks).toBe(12000);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send(payBody('card'))
      .expect(200);
  });
});
