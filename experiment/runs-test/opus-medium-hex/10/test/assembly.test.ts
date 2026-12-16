import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Order } from '../src/orders/domain/order';
import { DomainError } from '../src/shared/domain/errors';
import { bearer, setupTestApp, VALID_CARD, ADDRESS } from './helpers';

const now = new Date();
const place = () =>
  Order.place({
    deliveryAddress: { region: 'MOSCOW', city: 'Moscow', street: 'Tverskaya 1' },
    id: 'o',
    customerId: 'c',
    lines: [{ productId: 'p', productName: 'P', unitPriceKopecks: 20000, quantity: 1, currency: 'RUB' }],
    now,
  });

describe('Order assembly and cancellation (domain)', () => {
  it('paid order can be cancelled only before assembly starts', () => {
    const before = place();
    before.markPaid(now);
    expect(before.cancel('out of stock', now)).toEqual({ refundRequired: true, reason: 'out of stock' });
    expect(before.cancellationReason).toBe('out of stock');

    const after = place();
    after.markPaid(now);
    after.startAssembly(now);
    expect(after.isAssemblyStarted).toBe(true);
    expect(() => after.cancel('too late', now)).toThrow(/assembly has already started/);
    expect(after.status).toBe('paid');
  });

  it('unpaid order cannot be cancelled after assembly starts either', () => {
    const o = place();
    o.startAssembly(now);
    expect(() => o.cancel('changed my mind', now)).toThrow(/assembly/);
    expect(o.status).toBe('pending_payment');
  });

  it('reason is mandatory and limited', () => {
    expect(() => place().cancel('', now)).toThrow(/reason is required/);
    expect(() => place().cancel('   ', now)).toThrow(DomainError);
    expect(() => place().cancel(undefined, now)).toThrow(/reason is required/);
    expect(() => place().cancel('x'.repeat(501), now)).toThrow(/at most 500/);
    expect(place().cancel('  trimmed  ', now).reason).toBe('trimmed');
  });

  it('assembly cannot start twice or for cancelled / delivered orders', () => {
    const o = place();
    o.startAssembly(now);
    expect(() => o.startAssembly(now)).toThrow(/already started/);
    const cancelled = place();
    cancelled.cancel('no', now);
    expect(() => cancelled.startAssembly(now)).toThrow(/cancelled/);
    const delivered = place();
    delivered.markPaid(now);
    delivered.markDelivered(now);
    expect(() => delivered.startAssembly(now)).toThrow(/delivered/);
  });
});

describe('assembly and cancellation reason (API)', () => {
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

  async function placeOrder(token: string, pay: boolean) {
    const p = await t.product('Item', 20000, 10);
    await t.http().post('/cart/items').set(bearer(token)).send({ productId: p.id, quantity: 2 }).expect(201);
    const order = (await t.http().post('/orders').set(bearer(token)).send({ deliveryAddress: ADDRESS }).expect(201)).body;
    if (pay) await t.http().post(`/orders/${order.id}/pay`).set(bearer(token)).send(VALID_CARD).expect(201);
    return { order, product: p };
  }

  async function manager() {
    const u = await t.customer();
    await t.http().patch(`/users/${u.id}/role`).set(bearer(await t.adminToken())).send({ role: 'manager' }).expect(200);
    await t.http().patch(`/users/${u.id}/region`).set(bearer(await t.adminToken())).send({ region: 'Moscow' }).expect(200);
    return u;
  }

  const cancel = (orderId: string, token: string, reason?: string) =>
    t.http().post(`/orders/${orderId}/cancel`).set(bearer(token)).send(reason === undefined ? {} : { reason });

  it('manager or admin starts assembly; customer and support cannot', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token, true);
    await t.http().post(`/orders/${order.id}/start-assembly`).set(bearer(c.token)).expect(403);
    const support = await t.customer();
    await t.http().patch(`/users/${support.id}/role`).set(bearer(await t.adminToken())).send({ role: 'support' }).expect(200);
    await t.http().patch(`/users/${support.id}/region`).set(bearer(await t.adminToken())).send({ region: 'Moscow' }).expect(200);
    await t.http().post(`/orders/${order.id}/start-assembly`).set(bearer(support.token)).expect(403);

    const res = await t.http().post(`/orders/${order.id}/start-assembly`).set(bearer((await manager()).token)).expect(200);
    expect(res.body).toMatchObject({ status: 'paid', assemblyStarted: true });
    expect(res.body.assemblyStartedAt).toEqual(expect.any(String));
    await t.http().post(`/orders/${order.id}/start-assembly`).set(bearer(await t.adminToken())).expect(409);

    const fetched = await t.http().get(`/orders/${order.id}`).set(bearer(c.token)).expect(200);
    expect(fetched.body.assemblyStarted).toBe(true);
  });

  it('paid order cannot be cancelled once assembly started (not even by admin); nothing is refunded', async () => {
    const c = await t.customer();
    const { order, product } = await placeOrder(c.token, true);
    await t.http().post(`/orders/${order.id}/start-assembly`).set(bearer(await t.adminToken())).expect(200);

    const res = await cancel(order.id, c.token, 'changed my mind').expect(409);
    expect(res.body.error.message).toMatch(/assembly/);
    await cancel(order.id, await t.adminToken(), 'admin decision').expect(409);

    expect((await t.http().get(`/orders/${order.id}`).set(bearer(c.token))).body.status).toBe('paid');
    expect(await t.stockOf(product.id)).toBe(8);
    expect((await t.db.query('SELECT count(*)::int AS n FROM refunds')).rows[0].n).toBe(0);
    expect(t.notifications.sent).toEqual([]);
  });

  it('unpaid order cannot be cancelled once assembly started', async () => {
    const c = await t.customer();
    const { order, product } = await placeOrder(c.token, false);
    await t.http().post(`/orders/${order.id}/start-assembly`).set(bearer((await manager()).token)).expect(200);
    await cancel(order.id, c.token, 'changed my mind').expect(409);
    expect(await t.stockOf(product.id)).toBe(8);
  });

  it('reason is required for cancellation', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token, true);
    await cancel(order.id, c.token).expect(400);
    await cancel(order.id, c.token, '  ').expect(400);
    expect((await t.http().get(`/orders/${order.id}`).set(bearer(c.token))).body.status).toBe('paid');
  });

  it('the reason is stored on the order and passed to the refund and the notification', async () => {
    const c = await t.customer('reason@shop.test');
    const { order } = await placeOrder(c.token, true);

    const res = await cancel(order.id, c.token, 'Found a cheaper offer').expect(200);
    expect(res.body).toMatchObject({
      status: 'cancelled',
      cancellationReason: 'Found a cheaper offer',
      refund: { amountKopecks: 40000, reason: 'Found a cheaper offer' },
    });
    const fetched = await t.http().get(`/orders/${order.id}`).set(bearer(c.token)).expect(200);
    expect(fetched.body.cancellationReason).toBe('Found a cheaper offer');

    const refunds = (await t.db.query('SELECT reason FROM refunds WHERE order_id = $1', [order.id])).rows;
    expect(refunds).toEqual([{ reason: 'Found a cheaper offer' }]);

    expect(t.notifications.sent).toHaveLength(1);
    expect(t.notifications.sent[0].recipient).toBe('reason@shop.test');
    expect(t.notifications.sent[0].body).toContain('Reason: Found a cheaper offer');
    expect(t.notifications.sent[0].body).toContain('refund of 400.00 RUB');
  });

  it('admin cancelling a customer order passes its own reason to the customer', async () => {
    const c = await t.customer('victim@shop.test');
    const { order } = await placeOrder(c.token, false);
    await cancel(order.id, await t.adminToken(), 'Suspected fraud').expect(200);
    expect(t.notifications.sent[0]).toMatchObject({ recipient: 'victim@shop.test' });
    expect(t.notifications.sent[0].body).toContain('Reason: Suspected fraud');
    expect(t.notifications.sent[0].body).not.toContain('refund');
  });
});
