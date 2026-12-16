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

class RecordingNotifier implements OrderNotifier {
  sent: CancelledOrderNotification[] = [];

  async orderCancelled(notification: CancelledOrderNotification): Promise<void> {
    this.sent.push(notification);
  }
}

let ctx: TestContext;
const notifier = new RecordingNotifier();
let admin: { token: string; userId: string };
let manager: { token: string; userId: string };
let support: { token: string; userId: string };
let buyer: { token: string; userId: string };
let productId: string;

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
  manager = await registerUser(ctx.app, 'manager@example.com', 'manager');
  support = await registerUser(ctx.app, 'support@example.com', 'support');
  buyer = await registerUser(ctx.app, 'buyer@example.com');
  const product = await createProduct(ctx.app, admin.token, { name: 'Item', priceKopecks: 10000, stock: 100 });
  productId = product.id;
});

async function makeOrder(quantity = 2) {
  await addToCart(ctx.app, buyer.token, productId, quantity);
  return checkout(ctx.app, buyer.token);
}

async function payOrder(orderId: string) {
  await request(ctx.app)
    .post(`/api/orders/${orderId}/pay`)
    .set('Authorization', `Bearer ${buyer.token}`)
    .send({ method: 'card', cardNumber: GOOD_CARD })
    .expect(200);
}

function startAssembly(orderId: string, token = admin.token) {
  return request(ctx.app)
    .post(`/api/orders/${orderId}/start-assembly`)
    .set('Authorization', `Bearer ${token}`);
}

describe('assembly stage', () => {
  it('admin starts assembly and the flag is visible on the order', async () => {
    const order = await makeOrder();
    expect(order.assemblyStarted).toBe(false);
    const res = await startAssembly(order.id).expect(200);
    expect(res.body.order.assemblyStarted).toBe(true);
    const got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.assemblyStarted).toBe(true);
  });

  it('paid order cannot be cancelled once assembly started (owner or admin)', async () => {
    const order = await makeOrder();
    await payOrder(order.id);
    await startAssembly(order.id).expect(200);

    for (const token of [buyer.token, admin.token]) {
      await request(ctx.app)
        .post(`/api/orders/${order.id}/cancel`)
        .set('Authorization', `Bearer ${token}`)
        .send({ reason: 'changed my mind' })
        .expect(409);
    }
    expect(await getStock(ctx.db, productId)).toBe(98);
    const refunds = await ctx.db.query('SELECT * FROM refunds');
    expect(refunds.rows).toHaveLength(0);
    expect(notifier.sent).toHaveLength(0);
  });

  it('unpaid order cannot be cancelled once assembly started', async () => {
    const order = await makeOrder();
    await startAssembly(order.id).expect(200);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(409);
    expect(await getStock(ctx.db, productId)).toBe(98);
    expect(notifier.sent).toHaveLength(0);
  });

  it('paid order is still cancellable before assembly starts', async () => {
    const order = await makeOrder();
    await payOrder(order.id);
    const res = await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'no longer needed' })
      .expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(await getStock(ctx.db, productId)).toBe(100);
  });

  it('only admin can start assembly', async () => {
    const order = await makeOrder();
    for (const token of [buyer.token, manager.token, support.token]) {
      await startAssembly(order.id, token).expect(403);
    }
    const got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.assemblyStarted).toBe(false);
  });

  it('assembly cannot be started twice, on delivered or cancelled orders, or on unknown order', async () => {
    const order = await makeOrder();
    await startAssembly(order.id).expect(200);
    await startAssembly(order.id).expect(409);

    const delivered = await makeOrder();
    await payOrder(delivered.id);
    await request(ctx.app)
      .post(`/api/orders/${delivered.id}/deliver`)
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    await startAssembly(delivered.id).expect(409);

    const cancelled = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${cancelled.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'changed my mind' })
      .expect(200);
    await startAssembly(cancelled.id).expect(409);

    await startAssembly('00000000-0000-0000-0000-000000000000').expect(404);
  });
});

describe('cancellation reason', () => {
  it('reason is required: missing, empty or whitespace-only is rejected', async () => {
    const order = await makeOrder();
    await payOrder(order.id);
    for (const body of [{}, { reason: '' }, { reason: '   ' }, { reason: 42 }]) {
      await request(ctx.app)
        .post(`/api/orders/${order.id}/cancel`)
        .set('Authorization', `Bearer ${buyer.token}`)
        .send(body)
        .expect(400);
    }
    const got = await request(ctx.app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .expect(200);
    expect(got.body.order.status).toBe('paid');
    const refunds = await ctx.db.query('SELECT * FROM refunds');
    expect(refunds.rows).toHaveLength(0);
    expect(notifier.sent).toHaveLength(0);
  });

  it('refund record and notification carry the reason given by the canceller', async () => {
    const order = await makeOrder();
    await payOrder(order.id);
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ reason: '  item out of stock at warehouse  ' })
      .expect(200);

    const { rows } = await ctx.db.query<{ reason: string }>('SELECT reason FROM refunds');
    expect(rows).toEqual([{ reason: 'item out of stock at warehouse' }]);
    expect(notifier.sent).toEqual([
      {
        userId: buyer.userId,
        orderId: order.id,
        refundedKopecks: order.totalKopecks,
        reason: 'item out of stock at warehouse',
      },
    ]);
  });

  it('notification carries the reason for unpaid cancellation too', async () => {
    const order = await makeOrder();
    await request(ctx.app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ reason: 'ordered by mistake' })
      .expect(200);
    expect(notifier.sent).toEqual([
      { userId: buyer.userId, orderId: order.id, refundedKopecks: 0, reason: 'ordered by mistake' },
    ]);
  });
});
