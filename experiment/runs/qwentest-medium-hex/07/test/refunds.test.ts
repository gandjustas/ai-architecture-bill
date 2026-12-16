import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CancelledOrderNotification,
  OrderNotifier,
} from '../src/contexts/orders/application/ports';
import { CardPaymentGateway } from '../src/contexts/payments/application/ports';
import { StubCardGateway } from '../src/contexts/payments/infrastructure/stubCardGateway';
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

class RecordingNotifier implements OrderNotifier {
  sent: CancelledOrderNotification[] = [];

  async orderCancelled(notification: CancelledOrderNotification): Promise<void> {
    this.sent.push(notification);
  }
}

class RefundDecliningCardGateway implements CardPaymentGateway {
  private readonly inner = new StubCardGateway();

  charge(input: { cardNumber: string; amountKopecks: number; currency: 'RUB' | 'USD' | 'EUR' }) {
    return this.inner.charge(input);
  }

  async refund(_input: { transactionId: string; amountKopecks: number; currency: 'RUB' | 'USD' | 'EUR' }) {
    return { approved: false };
  }
}

let ctx: TestContext;
let failCtx: TestContext;
const notifier = new RecordingNotifier();
let admin: { token: string; userId: string };
let buyer: { token: string; userId: string };

beforeAll(async () => {
  ctx = await setupTestApp({ notifier });
  failCtx = await setupTestApp({ cardGateway: new RefundDecliningCardGateway() });
});

afterAll(async () => {
  await ctx.db.close();
  await failCtx.db.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
  notifier.sent = [];
  admin = await registerUser(ctx.app, 'admin@example.com', 'admin');
  buyer = await registerUser(ctx.app, 'buyer@example.com');
});

async function makePaidOrder(method: 'card' | 'paypal', priceKopecks = 15000, stock = 10, quantity = 2) {
  const product = await createProduct(ctx.app, admin.token, { name: 'Item', priceKopecks, stock });
  await addToCart(ctx.app, buyer.token, product.id, quantity);
  const order = await checkout(ctx.app, buyer.token);
  const payBody =
    method === 'card' ? { method, cardNumber: GOOD_CARD } : { method, payerId: 'PAYER-OK-123' };
  await request(ctx.app)
    .post(`/api/orders/${order.id}/pay`)
    .set('Authorization', `Bearer ${buyer.token}`)
    .send(payBody)
    .expect(200);
  return { product, order };
}

describe('delivery', () => {
  it('admin marks a paid order as delivered', async () => {
    const { order } = await makePaidOrder('card');
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/deliver`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    expect(res.body.order.status).toBe('delivered');
  });

  it('customer cannot mark orders as delivered', async () => {
    const { order } = await makePaidOrder('card');
    await request(ctx.app)
      .post(`/api/orders/${order.id}/deliver`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(403);
  });

  it('only paid orders can be delivered', async () => {
    const product = await createProduct(ctx.app, admin.token, { name: 'Item', priceKopecks: 100, stock: 5 });
    await addToCart(ctx.app, buyer.token, product.id, 1);
    const order = await checkout(ctx.app, buyer.token);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/deliver`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(409);
  });

  it('delivered order cannot be cancelled and stock stays deducted', async () => {
    const { product, order } = await makePaidOrder('card');
    await request(ctx.app)
      .post(`/api/orders/${order.id}/deliver`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(409);
    expect(await getStock(ctx.db, product.id)).toBe(8);
    expect(notifier.sent).toHaveLength(0);
    const { rows } = await ctx.db.query('SELECT * FROM refunds');
    expect(rows).toHaveLength(0);
  });
});

describe('cancellation with refund', () => {
  it('cancels a card-paid order: refund via card provider, stock restored, buyer notified', async () => {
    const { product, order } = await makePaidOrder('card');
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);

    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refundedKopecks).toBe(order.totalKopecks);
    expect(await getStock(ctx.db, product.id)).toBe(10);

    const { rows } = await ctx.db.query<{ method: string; status: string; amount: string }>(
      `SELECT p.method, r.status, r.amount_kopecks AS amount
       FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1`,
      [order.id],
    );
    expect(rows).toEqual([{ method: 'card', status: 'succeeded', amount: String(order.totalKopecks) }]);

    expect(notifier.sent).toEqual([
      { userId: buyer.userId, orderId: order.id, refundedKopecks: order.totalKopecks, reason: 'changed my mind' },
    ]);
  });

  it('cancels a paypal-paid order: refund goes through paypal provider', async () => {
    const { product, order } = await makePaidOrder('paypal');
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);

    expect(res.body.refundedKopecks).toBe(order.totalKopecks);
    expect(await getStock(ctx.db, product.id)).toBe(10);

    const { rows } = await ctx.db.query<{ method: string; status: string }>(
      `SELECT p.method, r.status FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1`,
      [order.id],
    );
    expect(rows).toEqual([{ method: 'paypal', status: 'succeeded' }]);
    expect(notifier.sent).toEqual([
      { userId: buyer.userId, orderId: order.id, refundedKopecks: order.totalKopecks, reason: 'changed my mind' },
    ]);
  });

  it('cancels a pending order without refund but still notifies the buyer', async () => {
    const product = await createProduct(ctx.app, admin.token, { name: 'Item', priceKopecks: 100, stock: 5 });
    await addToCart(ctx.app, buyer.token, product.id, 2);
    const order = await checkout(ctx.app, buyer.token);

    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refundedKopecks).toBe(0);
    expect(await getStock(ctx.db, product.id)).toBe(5);

    const { rows } = await ctx.db.query('SELECT * FROM refunds');
    expect(rows).toHaveLength(0);
    expect(notifier.sent).toEqual([
      { userId: buyer.userId, orderId: order.id, refundedKopecks: 0, reason: 'changed my mind' },
    ]);
  });

  it('second cancellation of a refunded order is rejected', async () => {
    const { order } = await makePaidOrder('card');
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(409);
    const { rows } = await ctx.db.query('SELECT * FROM refunds');
    expect(rows).toHaveLength(1);
  });

  it('declined refund rolls back the cancellation: order stays paid, stock deducted, no notification', async () => {
    const product = await createProduct(failCtx.app, admin.token, {
      name: 'Item',
      priceKopecks: 15000,
      stock: 10,
    });
    await addToCart(failCtx.app, buyer.token, product.id, 2);
    const order = await checkout(failCtx.app, buyer.token);
    await request(failCtx.app)
      .post(`/api/orders/${order.id}/pay`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ method: 'card', cardNumber: GOOD_CARD })
      .expect(200);

    await request(failCtx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(409);

    const got = await request(failCtx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.status).toBe('paid');
    expect(await getStock(failCtx.db, product.id)).toBe(8);
    expect(notifier.sent).toHaveLength(0);

    // the failed refund attempt is rolled back together with the cancellation
    const { rows } = await failCtx.db.query('SELECT * FROM refunds');
    expect(rows).toHaveLength(0);
  });
});
