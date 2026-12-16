import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PERMISSIONS, can } from '../src/permissions';
import {
  TestContext,
  addToCart,
  bearer,
  card,
  createAdmin,
  createProduct,
  createStaff,
  pendingOrder,
  registerCustomer,
  resetData,
  setupTestContext,
  stockOf,
  postOrder,
} from './helpers';

const REASON = 'Changed my mind';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setupTestContext();
});

afterAll(async () => {
  await ctx.pool.end();
});

beforeEach(async () => {
  await resetData(ctx.pool);
  ctx.notifier.clear();
});

/** A paid order of a fresh customer, plus a manager, a support agent and an admin. */
async function scenario() {
  const o = await pendingOrder(ctx, 15000, 2);
  const pay = await request(ctx.app)
    .post(`/orders/${o.order.id}/pay`)
    .set(bearer(o.customer.token))
    .send({ method: 'card', card: card() })
    .expect(200);
  const manager = await createStaff(ctx, 'manager');
  const support = await createStaff(ctx, 'support');
  return { ...o, payment: pay.body.payment, manager, support };
}

describe('permission table', () => {
  it('grants each role exactly what the requirements say', () => {
    const customer = { role: 'customer' as const };
    const manager = { role: 'manager' as const };
    const support = { role: 'support' as const };
    const admin = { role: 'admin' as const };

    expect(PERMISSIONS.filter((p) => can(customer, p))).toEqual([]);
    expect(PERMISSIONS.filter((p) => can(manager, p))).toEqual(['orders:read:region', 'orders:cancel:region', 'refunds:create']);
    expect(PERMISSIONS.filter((p) => can(support, p))).toEqual(['payments:read:region']);
    expect(PERMISSIONS.every((p) => can(admin, p))).toBe(true);
    expect(can(support, 'refunds:create')).toBe(false);
  });

  it('/auth/me reports the permissions of the current user', async () => {
    const support = await createStaff(ctx, 'support');
    const me = await request(ctx.app).get('/auth/me').set(bearer(support.token)).expect(200);
    expect(me.body.user.role).toBe('support');
    expect(me.body.user.region).toBe('RU-MOW');
    expect(me.body.permissions).toEqual(['payments:read:region']);
  });
});

describe('customer', () => {
  it('sees only their own orders and cannot see payments of others', async () => {
    const { customer, order } = await scenario();
    const other = await pendingOrder(ctx);
    const list = await request(ctx.app).get('/orders').set(bearer(customer.token)).expect(200);
    expect(list.body.orders.map((o: { id: number }) => o.id)).toEqual([order.id]);
    await request(ctx.app).get(`/orders/${other.order.id}`).set(bearer(customer.token)).expect(404);
    await request(ctx.app).get(`/orders/${other.order.id}/payments`).set(bearer(customer.token)).expect(404);
    await request(ctx.app).get('/payments').set(bearer(customer.token)).expect(403);

    // Own payments are visible.
    const own = await request(ctx.app).get(`/orders/${order.id}/payments`).set(bearer(customer.token)).expect(200);
    expect(own.body.payments).toHaveLength(1);
  });
});

describe('manager', () => {
  it('sees all orders of their region, but not how they were paid', async () => {
    const { manager, order } = await scenario();
    const other = await pendingOrder(ctx);

    const list = await request(ctx.app).get('/orders').set(bearer(manager.token)).expect(200);
    expect(list.body.orders.map((o: { id: number }) => o.id).sort()).toEqual([order.id, other.order.id].sort());

    const detail = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(manager.token)).expect(200);
    expect(detail.body.order).toMatchObject({ id: order.id, status: 'paid' });
    expect(detail.body.order.items).toHaveLength(1);
    expect(detail.body.order.payments).toBeUndefined();
    expect(detail.body.order.refunds).toBeUndefined();

    await request(ctx.app).get(`/orders/${order.id}/payments`).set(bearer(manager.token)).expect(403);
    await request(ctx.app).get('/payments').set(bearer(manager.token)).expect(403);
  });

  it('cannot deliver or pay for other customers’ orders', async () => {
    const { manager, order, product } = await scenario();
    await request(ctx.app).post(`/orders/${order.id}/deliver`).set(bearer(manager.token)).expect(403);

    const pending = await pendingOrder(ctx);
    await request(ctx.app)
      .post(`/orders/${pending.order.id}/pay`)
      .set(bearer(manager.token))
      .send({ method: 'card', card: card() })
      .expect(403);

    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(manager.token)).expect(200);
    expect(after.body.order.status).toBe('paid');
    expect(await stockOf(ctx.app, product.id)).toBe(8);
  });

  it('cannot manage products or users', async () => {
    const manager = await createStaff(ctx, 'manager');
    await request(ctx.app).post('/products').set(bearer(manager.token)).send({ name: 'X', priceMinor: 1, stock: 1 }).expect(403);
    await request(ctx.app).get('/users').set(bearer(manager.token)).expect(403);
  });
});

describe('manager cancels orders of their region', () => {
  it('a paid order is refunded, a pending one just cancelled', async () => {
    const { manager, order, product, customer, payment } = await scenario();
    const res = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(manager.token)).send({ reason: REASON }).expect(200);
    expect(res.body.order).toMatchObject({ status: 'cancelled', cancelledBy: manager.user.id });
    expect(res.body.refunds).toEqual([expect.objectContaining({ status: 'succeeded', amountMinor: 30000 })]);
    expect(ctx.cardGateway.isRefunded(payment.transactionId)).toBe(true);
    expect(await stockOf(ctx.app, product.id)).toBe(10);
    expect(ctx.notifier.sent).toEqual([expect.objectContaining({ to: customer.user.email })]);

    const pending = await pendingOrder(ctx);
    const p = await request(ctx.app).post(`/orders/${pending.order.id}/cancel`).set(bearer(manager.token)).send({ reason: REASON }).expect(200);
    expect(p.body.refunds).toEqual([]);
  });
});

describe('support', () => {
  it('sees all payments of their region with their refunds', async () => {
    const { support, customer, order, payment } = await scenario();
    const res = await request(ctx.app).get('/payments').set(bearer(support.token)).expect(200);
    expect(res.body.payments).toEqual([
      expect.objectContaining({
        id: payment.id,
        orderId: order.id,
        method: 'card',
        status: 'succeeded',
        currency: 'RUB',
        amountMinor: 30000,
        customerEmail: customer.user.email,
        orderStatus: 'paid',
        refunds: [],
      }),
    ]);

    const byOrder = await request(ctx.app).get(`/orders/${order.id}/payments`).set(bearer(support.token)).expect(200);
    expect(byOrder.body.payments).toHaveLength(1);

    // After an admin refund, support sees the refund too.
    const admin = await createAdmin(ctx);
    await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(admin.token)).send({ reason: REASON }).expect(200);
    const after = await request(ctx.app).get(`/payments?orderId=${order.id}`).set(bearer(support.token)).expect(200);
    expect(after.body.payments[0].orderStatus).toBe('cancelled');
    expect(after.body.payments[0].refunds).toEqual([expect.objectContaining({ status: 'succeeded', amountMinor: 30000 })]);
  });

  it('filters payments', async () => {
    const { support } = await scenario();
    const other = await pendingOrder(ctx);
    await request(ctx.app)
      .post(`/orders/${other.order.id}/pay`)
      .set(bearer(other.customer.token))
      .send({ method: 'paypal' })
      .expect(201);
    const paypal = await request(ctx.app).get('/payments?method=paypal').set(bearer(support.token)).expect(200);
    expect(paypal.body.payments.map((p: { method: string; status: string }) => `${p.method}:${p.status}`)).toEqual(['paypal:pending']);
    await request(ctx.app).get('/payments?status=bogus').set(bearer(support.token)).expect(400);
  });

  it('cannot refund: cancelling a paid order is refused and nothing changes', async () => {
    const { support, order, product, customer } = await scenario();
    const res = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(support.token)).send({ reason: REASON }).expect(403);
    expect(res.body.error.code).toBe('forbidden');

    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200);
    expect(after.body.order.status).toBe('paid');
    expect(after.body.order.refunds).toEqual([]);
    expect(ctx.cardGateway.isRefunded(after.body.order.payments[0].transactionId)).toBe(false);
    expect(await stockOf(ctx.app, product.id)).toBe(8);
    expect(ctx.notifier.sent).toEqual([]);
  });

  it('does not see orders themselves', async () => {
    const { support, order } = await scenario();
    const list = await request(ctx.app).get('/orders').set(bearer(support.token)).expect(200);
    expect(list.body.orders).toEqual([]);
    await request(ctx.app).get(`/orders/${order.id}`).set(bearer(support.token)).expect(404);
  });

  it('cannot deliver orders or manage products', async () => {
    const { support, order } = await scenario();
    await request(ctx.app).post(`/orders/${order.id}/deliver`).set(bearer(support.token)).expect(403);
    await request(ctx.app).patch('/products/1').set(bearer(support.token)).send({ stock: 1 }).expect(403);
  });
});

describe('admin', () => {
  it('can cancel any order of their region: pending, or paid with a refund', async () => {
    const { order, product, customer } = await scenario();
    const admin = await createAdmin(ctx);
    const paid = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(admin.token)).send({ reason: REASON }).expect(200);
    expect(paid.body.refunds[0]).toMatchObject({ status: 'succeeded' });
    expect(await stockOf(ctx.app, product.id)).toBe(10);
    expect(ctx.notifier.sent).toEqual([expect.objectContaining({ to: customer.user.email })]);

    const pending = await pendingOrder(ctx);
    const res = await request(ctx.app).post(`/orders/${pending.order.id}/cancel`).set(bearer(admin.token)).send({ reason: REASON }).expect(200);
    expect(res.body.refunds).toEqual([]);
  });

  it('sees all orders of their region including payments', async () => {
    const { order } = await scenario();
    const admin = await createAdmin(ctx);
    const res = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(admin.token)).expect(200);
    expect(res.body.order.payments).toHaveLength(1);
    await request(ctx.app).get('/payments').set(bearer(admin.token)).expect(200);
  });

  it('assigns manager and support roles', async () => {
    const admin = await createAdmin(ctx);
    const c = await registerCustomer(ctx.app);
    await request(ctx.app).get('/payments').set(bearer(c.token)).expect(403);

    await request(ctx.app).patch(`/users/${c.user.id}/role`).set(bearer(admin.token)).send({ role: 'support' }).expect(200);
    await request(ctx.app).get('/payments').set(bearer(c.token)).expect(200);
    await request(ctx.app).get('/orders/1').set(bearer(c.token)).expect(404);

    await request(ctx.app).patch(`/users/${c.user.id}/role`).set(bearer(admin.token)).send({ role: 'manager' }).expect(200);
    await request(ctx.app).get('/payments').set(bearer(c.token)).expect(403);

    await request(ctx.app).patch(`/users/${c.user.id}/role`).set(bearer(admin.token)).send({ role: 'superuser' }).expect(400);
    await request(ctx.app).patch(`/users/${admin.user.id}/role`).set(bearer(admin.token)).send({ role: 'manager' }).expect(400);
  });
});

describe('staff are also shoppers', () => {
  it('a support agent can buy, see and cancel their own order', async () => {
    const admin = await createAdmin(ctx);
    const support = await createStaff(ctx, 'support');
    const p = await createProduct(ctx.app, admin.token, { priceMinor: 10000, stock: 3 });
    await addToCart(ctx.app, support.token, p.id, 1);
    const order = (await postOrder(ctx.app, support.token).expect(201)).body.order;
    await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(support.token)).send({ method: 'card', card: card() }).expect(200);

    const list = await request(ctx.app).get('/orders').set(bearer(support.token)).expect(200);
    expect(list.body.orders.map((o: { id: number }) => o.id)).toEqual([order.id]);
    // Refunding one's own order is a customer right, not a staff one.
    const res = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(support.token)).send({ reason: REASON }).expect(200);
    expect(res.body.refunds[0].status).toBe('succeeded');
  });
});
