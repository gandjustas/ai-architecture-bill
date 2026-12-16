import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CancelledOrderNotification,
  OrderNotifier,
} from '../src/contexts/orders/application/ports';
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

class RecordingNotifier implements OrderNotifier {
  sent: CancelledOrderNotification[] = [];

  async orderCancelled(notification: CancelledOrderNotification): Promise<void> {
    this.sent.push(notification);
  }
}

let ctx: TestContext;
const notifier = new RecordingNotifier();
let admin: { token: string; userId: string };
let buyer: { token: string; userId: string };

beforeAll(async () => {
  ctx = await setupTestApp({ notifier });
});

afterAll(async () => {
  await ctx.db.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
  notifier.sent = [];
  admin = await registerUser(ctx.app, 'admin@example.com', 'admin');
  buyer = await registerUser(ctx.app, 'buyer@example.com');
});

async function makeOrder(totalKopecks = 30000) {
  const product = await createProduct(ctx.app, admin.token, {
    name: 'Item',
    priceKopecks: totalKopecks,
    stock: 10,
  });
  await addToCart(ctx.app, buyer.token, product.id, 1);
  const order = await checkout(ctx.app, buyer.token);
  return { product, order };
}

function pay(orderId: string, body: Record<string, unknown>) {
  return request(ctx.app)
    .post(`/api/orders/${orderId}/pay`)
    .set('Authorization', `Bearer ${buyer.token}`)
    .send(body);
}

async function orderStatus(orderId: string): Promise<string> {
  const res = await request(ctx.app)
    .get(`/api/orders/${orderId}`)
    .set('Authorization', `Bearer ${buyer.token}`)
    .expect(200);
  return res.body.order.status;
}

describe('paying in parts', () => {
  it('order becomes paid only when successful payments cover the total', async () => {
    const { order } = await makeOrder(30000);
    const first = await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 10000 }).expect(200);
    expect(first.body.orderStatus).toBe('pending');
    expect(first.body.paidKopecks).toBe(10000);
    expect(first.body.remainingKopecks).toBe(20000);
    expect(first.body.payment.amountKopecks).toBe(10000);
    expect(await orderStatus(order.id)).toBe('pending');

    const second = await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 20000 }).expect(200);
    expect(second.body.orderStatus).toBe('paid');
    expect(second.body.paidKopecks).toBe(30000);
    expect(second.body.remainingKopecks).toBe(0);
    expect(await orderStatus(order.id)).toBe('paid');

    const list = await request(ctx.app)
      .get(`/api/orders/${order.id}/payments`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(list.body.payments.map((p: { amountKopecks: number }) => p.amountKopecks)).toEqual([10000, 20000]);
  });

  it('parts can use different methods', async () => {
    const { order } = await makeOrder(30000);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 12000 }).expect(200);
    const last = await pay(order.id, { method: 'paypal', payerId: 'PAYER-OK-123', amountKopecks: 18000 }).expect(200);
    expect(last.body.orderStatus).toBe('paid');

    const { rows } = await ctx.db.query<{ method: string; amount: string }>(
      'SELECT method, amount_kopecks AS amount FROM payments ORDER BY created_at, id',
    );
    expect(rows).toEqual([
      { method: 'card', amount: '12000' },
      { method: 'paypal', amount: '18000' },
    ]);
  });

  it('amount defaults to the remaining total', async () => {
    const { order } = await makeOrder(30000);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 10000 }).expect(200);
    const last = await pay(order.id, { method: 'card', cardNumber: GOOD_CARD }).expect(200);
    expect(last.body.payment.amountKopecks).toBe(20000);
    expect(last.body.orderStatus).toBe('paid');
  });

  it('declined partial payment does not count towards the paid sum', async () => {
    const { order } = await makeOrder(30000);
    await pay(order.id, { method: 'card', cardNumber: DECLINED_CARD, amountKopecks: 10000 }).expect(402);
    expect(await orderStatus(order.id)).toBe('pending');
    const res = await pay(order.id, { method: 'card', cardNumber: GOOD_CARD }).expect(200);
    expect(res.body.payment.amountKopecks).toBe(30000);
    expect(res.body.orderStatus).toBe('paid');
  });
});

describe('overpayment is forbidden', () => {
  it('rejects a single payment above the order total', async () => {
    const { order } = await makeOrder(30000);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 30001 }).expect(409);
    const { rows } = await ctx.db.query('SELECT * FROM payments');
    expect(rows).toHaveLength(0);
    expect(await orderStatus(order.id)).toBe('pending');
  });

  it('rejects a partial payment above the remaining amount', async () => {
    const { order } = await makeOrder(30000);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 10000 }).expect(200);
    await pay(order.id, { method: 'paypal', payerId: 'PAYER-OK-123', amountKopecks: 20001 }).expect(409);
    const { rows } = await ctx.db.query('SELECT * FROM payments');
    expect(rows).toHaveLength(1);
    await pay(order.id, { method: 'paypal', payerId: 'PAYER-OK-123', amountKopecks: 20000 }).expect(200);
    expect(await orderStatus(order.id)).toBe('paid');
  });

  it('rejects invalid amounts', async () => {
    const { order } = await makeOrder(30000);
    for (const amountKopecks of [0, -5, 1.5, '100']) {
      await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks }).expect(400);
    }
  });

  it('cannot pay anything once the order is fully paid', async () => {
    const { order } = await makeOrder(30000);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD }).expect(200);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 1 }).expect(409);
  });
});

describe('cancellation refunds every successful payment', () => {
  it('refunds all parts of a partially paid order via their own providers', async () => {
    const { product, order } = await makeOrder(30000);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 10000 }).expect(200);
    await pay(order.id, { method: 'paypal', payerId: 'PAYER-OK-123', amountKopecks: 5000 }).expect(200);
    expect(await orderStatus(order.id)).toBe('pending');

    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'partial refund test' })
      .expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refundedKopecks).toBe(15000);
    expect(await getStock(ctx.db, product.id)).toBe(10);

    const { rows } = await ctx.db.query<{ method: string; amount: string; reason: string }>(
      `SELECT p.method, r.amount_kopecks AS amount, r.reason
       FROM refunds r JOIN payments p ON p.id = r.payment_id ORDER BY p.created_at, p.id`,
    );
    expect(rows).toEqual([
      { method: 'card', amount: '10000', reason: 'partial refund test' },
      { method: 'paypal', amount: '5000', reason: 'partial refund test' },
    ]);
    expect(notifier.sent).toEqual([
      { userId: buyer.userId, orderId: order.id, refundedKopecks: 15000, reason: 'partial refund test' },
    ]);
  });

  it('refunds all parts of a fully paid mixed-method order', async () => {
    const { order } = await makeOrder(30000);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 12000 }).expect(200);
    await pay(order.id, { method: 'paypal', payerId: 'PAYER-OK-123', amountKopecks: 18000 }).expect(200);
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'no longer needed' })
      .expect(200);
    expect(res.body.refundedKopecks).toBe(30000);
    const { rows } = await ctx.db.query('SELECT * FROM refunds');
    expect(rows).toHaveLength(2);
  });

  it('declined payments are not refunded', async () => {
    const { order } = await makeOrder(30000);
    await pay(order.id, { method: 'card', cardNumber: DECLINED_CARD, amountKopecks: 10000 }).expect(402);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 10000 }).expect(200);
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    expect(res.body.refundedKopecks).toBe(10000);
    const { rows } = await ctx.db.query('SELECT * FROM refunds');
    expect(rows).toHaveLength(1);
  });
});

describe('minimum amount rule with partial payments', () => {
  it('applies to the order total, so parts below the minimum are allowed', async () => {
    const { order } = await makeOrder(12000);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 6000 }).expect(200);
    const last = await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 6000 }).expect(200);
    expect(last.body.orderStatus).toBe('paid');
  });

  it('still blocks any payment of a below-minimum order', async () => {
    const { order } = await makeOrder(9999);
    await pay(order.id, { method: 'card', cardNumber: GOOD_CARD, amountKopecks: 5000 }).expect(409);
  });
});
