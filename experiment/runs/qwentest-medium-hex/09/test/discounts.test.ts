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

async function orderWithTotal(
  baseTotalKopecks: number,
  promoCode?: string,
  currency?: 'RUB' | 'USD' | 'EUR',
) {
  const product = await createProduct(ctx.app, admin.token, {
    name: 'Item',
    priceKopecks: baseTotalKopecks,
    stock: 10,
    currency,
  });
  await addToCart(ctx.app, buyer.token, product.id, 1);
  const order = await checkout(ctx.app, buyer.token, promoCode);
  return { product, order };
}

describe('order discount at checkout', () => {
  it('no discount at or below 5000 RUB', async () => {
    const { order } = await orderWithTotal(500000);
    expect(order.discountKopecks).toBe(0);
    expect(order.totalKopecks).toBe(500000);
    expect(order.promoCode).toBeNull();
  });

  it('10% discount strictly above 5000 RUB', async () => {
    const { order } = await orderWithTotal(500001);
    expect(order.discountKopecks).toBe(50000);
    expect(order.totalKopecks).toBe(450001);
  });

  it('SALE20 gives 20% on a small order', async () => {
    const { order } = await orderWithTotal(100000, 'SALE20');
    expect(order.discountKopecks).toBe(20000);
    expect(order.totalKopecks).toBe(80000);
    expect(order.promoCode).toBe('SALE20');
  });

  it('discounts do not stack: the bigger one wins', async () => {
    const { order } = await orderWithTotal(600000, 'SALE20');
    expect(order.discountKopecks).toBe(120000);
    expect(order.totalKopecks).toBe(480000);
  });

  it('large-order discount is RUB-based; SALE20 works for USD too', async () => {
    const usdNoPromo = await orderWithTotal(600000, undefined, 'USD');
    expect(usdNoPromo.order.discountKopecks).toBe(0);
    expect(usdNoPromo.order.totalKopecks).toBe(600000);
    const usdPromo = await orderWithTotal(600000, 'SALE20', 'USD');
    expect(usdPromo.order.discountKopecks).toBe(120000);
    expect(usdPromo.order.totalKopecks).toBe(480000);
  });

  it('rejects unknown promo code without creating an order or touching stock', async () => {
    const product = await createProduct(ctx.app, admin.token, { name: 'Item', priceKopecks: 10000, stock: 5 });
    await addToCart(ctx.app, buyer.token, product.id, 1);
    await request(ctx.app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ promoCode: 'FREE50', deliveryAddress: { region: 'RU-MOW' } })
      .expect(400);
    expect(await getStock(ctx.db, product.id)).toBe(5);
    const orders = await request(ctx.app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(orders.body.orders).toHaveLength(0);
  });

  it('persists discount and promo code on the order', async () => {
    const { order } = await orderWithTotal(600000, 'SALE20');
    const got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order).toMatchObject({
      totalKopecks: 480000,
      discountKopecks: 120000,
      promoCode: 'SALE20',
    });
  });
});

describe('payment, refund and minimum amount use the discounted total', () => {
  it('charges and refunds the discounted amount', async () => {
    const { order } = await orderWithTotal(600000, 'SALE20');
    const pay = await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(200);
    expect(pay.body.payment.amountKopecks).toBe(480000);

    const cancel = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    expect(cancel.body.refundedKopecks).toBe(480000);

    const { rows } = await ctx.db.query<{ amount: string }>(
      'SELECT amount_kopecks AS amount FROM refunds',
    );
    expect(rows).toEqual([{ amount: '480000' }]);
  });

  it('minimum-amount rule applies after discount: 120 RUB - 20% = 96 RUB is not payable', async () => {
    const { order } = await orderWithTotal(12000, 'SALE20');
    expect(order.totalKopecks).toBe(9600);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(409);
  });

  it('discounted total exactly at the minimum is payable', async () => {
    const { order } = await orderWithTotal(12500, 'SALE20');
    expect(order.totalKopecks).toBe(10000);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(200);
  });
});
