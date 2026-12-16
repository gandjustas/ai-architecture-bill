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

describe('product currency', () => {
  it('defaults to RUB and accepts USD/EUR', async () => {
    const rub = await createProduct(ctx.app, admin.token, { name: 'Rub', priceKopecks: 100, stock: 1 });
    const usd = await createProduct(ctx.app, admin.token, {
      name: 'Usd',
      priceKopecks: 999,
      stock: 1,
      currency: 'USD',
    });
    const eur = await createProduct(ctx.app, admin.token, {
      name: 'Eur',
      priceKopecks: 850,
      stock: 1,
      currency: 'EUR',
    });
    expect(rub.currency).toBe('RUB');
    expect(usd.currency).toBe('USD');
    expect(eur.currency).toBe('EUR');

    const list = await request(ctx.app).get('/api/products').expect(200);
    expect(list.body.products.map((p: { currency: string }) => p.currency).sort()).toEqual([
      'EUR',
      'RUB',
      'USD',
    ]);
  });

  it('rejects unknown currency', async () => {
    await request(ctx.app)
      .post('/api/products')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Bad', priceKopecks: 100, stock: 1, currency: 'GBP' })
      .expect(400);
  });
});

describe('single-currency order rule', () => {
  it('rejects checkout with mixed currencies and keeps stock unchanged', async () => {
    const rub = await createProduct(ctx.app, admin.token, { name: 'Rub', priceKopecks: 10000, stock: 5 });
    const usd = await createProduct(ctx.app, admin.token, {
      name: 'Usd',
      priceKopecks: 500,
      stock: 5,
      currency: 'USD',
    });
    await addToCart(ctx.app, buyer.token, rub.id, 1);
    await addToCart(ctx.app, buyer.token, usd.id, 1);

    await request(ctx.app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ deliveryAddress: { region: 'RU-MOW' } })
      .expect(400);

    expect(await getStock(ctx.db, rub.id)).toBe(5);
    expect(await getStock(ctx.db, usd.id)).toBe(5);
    const orders = await request(ctx.app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(orders.body.orders).toHaveLength(0);
  });

  it('creates a USD order when all items are USD', async () => {
    const p1 = await createProduct(ctx.app, admin.token, {
      name: 'A',
      priceKopecks: 1200,
      stock: 5,
      currency: 'USD',
    });
    const p2 = await createProduct(ctx.app, admin.token, {
      name: 'B',
      priceKopecks: 300,
      stock: 5,
      currency: 'USD',
    });
    await addToCart(ctx.app, buyer.token, p1.id, 2);
    await addToCart(ctx.app, buyer.token, p2.id, 1);

    const order = await checkout(ctx.app, buyer.token);
    expect(order.currency).toBe('USD');
    expect(order.totalKopecks).toBe(2 * 1200 + 300);
  });

  it('cart items expose their currency', async () => {
    const rub = await createProduct(ctx.app, admin.token, { name: 'Rub', priceKopecks: 100, stock: 5 });
    const eur = await createProduct(ctx.app, admin.token, {
      name: 'Eur',
      priceKopecks: 200,
      stock: 5,
      currency: 'EUR',
    });
    await addToCart(ctx.app, buyer.token, rub.id, 1);
    await addToCart(ctx.app, buyer.token, eur.id, 1);
    const cart = await request(ctx.app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    const byName = new Map(cart.body.items.map((i: { productName: string }) => [i.productName, i]));
    expect(byName.get('Rub')).toMatchObject({ currency: 'RUB' });
    expect(byName.get('Eur')).toMatchObject({ currency: 'EUR' });
  });
});

describe('payment and refund in order currency', () => {
  it('card payment and refund carry the USD order currency', async () => {
    const product = await createProduct(ctx.app, admin.token, {
      name: 'Usd item',
      priceKopecks: 1500,
      stock: 10,
      currency: 'USD',
    });
    await addToCart(ctx.app, buyer.token, product.id, 2);
    const order = await checkout(ctx.app, buyer.token);

    const pay = await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(200);
    expect(pay.body.payment).toMatchObject({ currency: 'USD', amountKopecks: 3000 });

    const cancel = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    expect(cancel.body.refundedKopecks).toBe(3000);

    const { rows } = await ctx.db.query<{ currency: string }>(
      `SELECT r.currency FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1`,
      [order.id],
    );
    expect(rows).toEqual([{ currency: 'USD' }]);
  });

  it('paypal payment and refund carry the EUR order currency', async () => {
    const product = await createProduct(ctx.app, admin.token, {
      name: 'Eur item',
      priceKopecks: 2750,
      stock: 10,
      currency: 'EUR',
    });
    await addToCart(ctx.app, buyer.token, product.id, 1);
    const order = await checkout(ctx.app, buyer.token);

    const pay = await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'paypal', payerId: 'PAYER-OK-123' })
      .expect(200);
    expect(pay.body.payment).toMatchObject({ currency: 'EUR', amountKopecks: 2750 });

    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);

    const { rows } = await ctx.db.query<{ currency: string; method: string }>(
      `SELECT r.currency, p.method FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1`,
      [order.id],
    );
    expect(rows).toEqual([{ currency: 'EUR', method: 'paypal' }]);
  });

  it('existing RUB flow keeps working end to end', async () => {
    const product = await createProduct(ctx.app, admin.token, { name: 'Rub', priceKopecks: 10000, stock: 3 });
    await addToCart(ctx.app, buyer.token, product.id, 1);
    const order = await checkout(ctx.app, buyer.token);
    expect(order.currency).toBe('RUB');
    const pay = await request(ctx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ cardNumber: GOOD_CARD })
      .expect(200);
    expect(pay.body.payment.currency).toBe('RUB');
  });
});
