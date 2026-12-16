import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RefundOrderPayment } from '../src/payments/application/refund-order';
import { Payment } from '../src/payments/domain/payment';
import { Role } from '../src/shared/domain/actor';
import { DomainError } from '../src/shared/domain/errors';
import { bearer, setupTestApp, VALID_CARD, ADDRESS, REGION } from './helpers';

let t: Awaited<ReturnType<typeof setupTestApp>>;

beforeAll(async () => {
  t = await setupTestApp();
});
afterAll(async () => {
  await t.db.close();
});
beforeEach(async () => {
  await t.reset();
});

async function staff(role: Role, region: string | null = REGION) {
  const user = await t.customer(`${role}-${Math.random().toString(36).slice(2)}@shop.test`);
  const admin = bearer(await t.adminToken());
  const res = await t.http().patch(`/users/${user.id}/role`).set(admin).send({ role }).expect(200);
  expect(res.body.role).toBe(role);
  if (region) await t.http().patch(`/users/${user.id}/region`).set(admin).send({ region }).expect(200);
  return user; // the role is re-read on every request, the token stays valid
}

async function paidOrder(token: string) {
  const p = await t.product('Item', 10000, 10);
  await t.http().post('/cart/items').set(bearer(token)).send({ productId: p.id, quantity: 1 }).expect(201);
  const order = (await t.http().post('/orders').set(bearer(token)).send({ deliveryAddress: ADDRESS }).expect(201)).body;
  await t.http().post(`/orders/${order.id}/pay`).set(bearer(token)).send(VALID_CARD).expect(201);
  return { order, product: p };
}

describe('role management', () => {
  it('only an admin assigns roles; unknown roles are rejected', async () => {
    const c = await t.customer();
    const manager = await staff('manager');
    await t.http().patch(`/users/${c.id}/role`).set(bearer(c.token)).send({ role: 'admin' }).expect(403);
    await t.http().patch(`/users/${c.id}/role`).set(bearer(manager.token)).send({ role: 'support' }).expect(403);
    await t.http().patch(`/users/${c.id}/role`).set(bearer(await t.adminToken())).send({ role: 'boss' }).expect(400);
    await t.http().patch('/users/00000000-0000-0000-0000-000000000000/role').set(bearer(await t.adminToken())).send({ role: 'manager' }).expect(404);
  });

  it('an admin cannot demote themself', async () => {
    const admin = bearer(await t.adminToken());
    const me = await t.http().get('/auth/me').set(admin).expect(200);
    await t.http().patch(`/users/${me.body.id}/role`).set(admin).send({ role: 'customer' }).expect(409);
  });

  it('role changes apply immediately', async () => {
    const c = await t.customer();
    await t.http().get('/payments').set(bearer(c.token)).expect(403);
    await t.http().patch(`/users/${c.id}/role`).set(bearer(await t.adminToken())).send({ role: 'support' }).expect(200);
    await t.http().get('/payments').set(bearer(c.token)).expect(200);
  });
});

describe('order visibility by role', () => {
  it('customer sees only own orders; manager and admin see all; support sees no foreign orders', async () => {
    const c1 = await t.customer();
    const c2 = await t.customer();
    const { order: o1 } = await paidOrder(c1.token);
    const { order: o2 } = await paidOrder(c2.token);
    const manager = await staff('manager');
    const support = await staff('support');

    const ids = async (token: string) => (await t.http().get('/orders').set(bearer(token)).expect(200)).body.map((o: any) => o.id).sort();
    expect(await ids(c1.token)).toEqual([o1.id]);
    expect(await ids(manager.token)).toEqual([o1.id, o2.id].sort());
    expect(await ids(await t.adminToken())).toEqual([o1.id, o2.id].sort());
    expect(await ids(support.token)).toEqual([]);

    await t.http().get(`/orders/${o2.id}`).set(bearer(c1.token)).expect(404);
    await t.http().get(`/orders/${o2.id}`).set(bearer(manager.token)).expect(200);
    await t.http().get(`/orders/${o2.id}`).set(bearer(support.token)).expect(404);
  });
});

describe('cancellation by role', () => {
  it('admin can cancel any order (paid ones are refunded)', async () => {
    const c = await t.customer();
    const { order, product } = await paidOrder(c.token);
    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(await t.adminToken())).send({ reason: 'changed my mind' }).expect(200);
    expect(res.body.refund).toMatchObject({ amountKopecks: 10000 });
    expect(await t.stockOf(product.id)).toBe(10);
  });

  it('manager can cancel orders of their region (requirement changed: previously admin only)', async () => {
    const c = await t.customer();
    const { order, product } = await paidOrder(c.token);
    const manager = await staff('manager');
    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(manager.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(res.body.refund).toMatchObject({ amountKopecks: 10000 });
    expect(await t.stockOf(product.id)).toBe(10);
  });

  it('customer cannot cancel foreign orders', async () => {
    const c1 = await t.customer();
    const c2 = await t.customer();
    const { order } = await paidOrder(c1.token);
    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c2.token)).send({ reason: 'changed my mind' }).expect(404);
  });

  it('manager can mark delivery; support and customers cannot', async () => {
    const c = await t.customer();
    const { order } = await paidOrder(c.token);
    const support = await staff('support');
    await t.http().post(`/orders/${order.id}/deliver`).set(bearer(support.token)).expect(403);
    await t.http().post(`/orders/${order.id}/deliver`).set(bearer(c.token)).expect(403);
    await t.http().post(`/orders/${order.id}/deliver`).set(bearer((await staff('manager')).token)).expect(200);
  });
});

describe('support and payments', () => {
  it('support sees all payments, including per order', async () => {
    const c1 = await t.customer();
    const c2 = await t.customer();
    const { order: o1 } = await paidOrder(c1.token);
    await paidOrder(c2.token);
    const support = await staff('support');

    const all = await t.http().get('/payments').set(bearer(support.token)).expect(200);
    expect(all.body).toHaveLength(2);
    expect(all.body[0]).toMatchObject({ method: 'card', status: 'succeeded', cardLast4: '4242' });

    const one = await t.http().get(`/orders/${o1.id}/payments`).set(bearer(support.token)).expect(200);
    expect(one.body.map((p: any) => p.orderId)).toEqual([o1.id]);
    const filtered = await t.http().get(`/payments?orderId=${o1.id}`).set(bearer(support.token)).expect(200);
    expect(filtered.body).toHaveLength(1);
  });

  it('support cannot refund: cancelling a customer’s paid order is refused and no money moves', async () => {
    const c = await t.customer();
    const { order } = await paidOrder(c.token);
    const support = await staff('support');

    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(support.token)).send({ reason: 'changed my mind' }).expect(404);
    const payments = await t.http().get(`/orders/${order.id}/payments`).set(bearer(support.token)).expect(200);
    expect(payments.body[0].status).toBe('succeeded');
    expect((await t.db.query('SELECT count(*)::int AS n FROM refunds')).rows[0].n).toBe(0);
  });

  it('customers see payments of their own orders only; managers do not see payments', async () => {
    const c1 = await t.customer();
    const c2 = await t.customer();
    const { order } = await paidOrder(c1.token);
    await t.http().get(`/orders/${order.id}/payments`).set(bearer(c1.token)).expect(200);
    await t.http().get(`/orders/${order.id}/payments`).set(bearer(c2.token)).expect(404);
    await t.http().get('/payments').set(bearer(c1.token)).expect(403);
    await t.http().get('/payments').set(bearer((await staff('manager')).token)).expect(403);
  });
});

describe('refund policy in the payments context', () => {
  const payment = () =>
    Payment.card({
      id: 'p1',
      orderId: 'o1',
      amountKopecks: 100,
      currency: 'RUB',
      cardLast4: '4242',
      result: { approved: true, transactionId: 'tx' },
      now: new Date(),
    });

  function service() {
    const p = payment();
    const refunds: unknown[] = [];
    const svc = new RefundOrderPayment(
      { save: async () => {}, findById: async () => p, findByIdForUpdate: async () => p, listByOrder: async () => [p], listByOrders: async () => [p] },
      { save: async (r) => void refunds.push(r), listByOrder: async () => [] },
      { getOrderAccess: async () => ({ customerId: 'owner', region: 'MOSCOW' }) },
      { charge: async () => ({ approved: true, transactionId: 'x' }), refund: async () => ({ approved: true, refundId: 'r' }) },
      {} as any,
      { run: (work) => work() },
      { next: () => 'refund-id' },
      { now: () => new Date() },
    );
    return { svc, refunds };
  }

  it.each<[Role, string, boolean]>([
    ['customer', 'owner', true],
    ['customer', 'stranger', false],
    ['support', 'support-user', false],
    ['manager', 'manager-user', true],
    ['admin', 'admin-user', true],
  ])('%s (%s) may refund: %s', async (role, userId, allowed) => {
    const { svc, refunds } = service();
    const call = svc.refundOrder('o1', 'test', { userId, role, region: 'MOSCOW' });
    if (allowed) {
      await expect(call).resolves.toMatchObject({ totalKopecks: 100, refunds: [{ amountKopecks: 100 }] });
      expect(refunds).toHaveLength(1);
    } else {
      await expect(call).rejects.toSatisfy((e: unknown) => e instanceof DomainError && e.code === 'FORBIDDEN');
      expect(refunds).toHaveLength(0);
    }
  });
});
