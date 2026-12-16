import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Money } from '../src/payments/application/ports';
import { StubCardGateway } from '../src/payments/infrastructure/adapters';
import { bearer, setupTestApp, VALID_CARD, ADDRESS } from './helpers';

let t: Awaited<ReturnType<typeof setupTestApp>>;

/** Card gateway whose refunds can be switched off to test atomicity. */
class SwitchableCardGateway extends StubCardGateway {
  refundsDeclined = false;
  readonly refundCalls: { transactionId: string; amountKopecks: number; currency: string }[] = [];
  async refund(transactionId: string, money: Money, reference: string) {
    this.refundCalls.push({ transactionId, ...money });
    if (this.refundsDeclined) return { approved: false as const, reason: 'issuer unavailable' };
    return super.refund(transactionId, money, reference);
  }
}
const cardGateway = new SwitchableCardGateway();

beforeAll(async () => {
  t = await setupTestApp({ cardGateway });
});
afterAll(async () => {
  await t.db.close();
});
beforeEach(async () => {
  await t.reset();
  cardGateway.refundsDeclined = false;
  cardGateway.refundCalls.length = 0;
});

async function paidOrder(token: string, method: 'card' | 'paypal', priceKopecks = 25000, quantity = 2) {
  const p = await t.product('Item', priceKopecks, 10);
  await t.http().post('/cart/items').set(bearer(token)).send({ productId: p.id, quantity }).expect(201);
  const order = (await t.http().post('/orders').set(bearer(token)).send({ deliveryAddress: ADDRESS }).expect(201)).body;
  if (method === 'card') {
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(token)).send(VALID_CARD).expect(201);
  } else {
    const start = await t.http().post(`/orders/${order.id}/pay`).set(bearer(token)).send({ method: 'paypal' }).expect(202);
    await t.http().post(`/payments/${start.body.id}/capture`).set(bearer(token)).expect(201);
  }
  return { order, product: p };
}

const paymentsOf = async (orderId: string) =>
  (await t.db.query('SELECT method, status FROM payments WHERE order_id = $1', [orderId])).rows;
const refundsOf = async (orderId: string) =>
  (await t.db.query('SELECT method, amount_kopecks, provider_refund_id FROM refunds WHERE order_id = $1', [orderId])).rows;

describe('delivery', () => {
  it('admin marks a paid order delivered; it can no longer be cancelled', async () => {
    const c = await t.customer();
    const { order, product } = await paidOrder(c.token, 'card');
    const admin = bearer(await t.adminToken());

    const res = await t.http().post(`/orders/${order.id}/deliver`).set(admin).expect(200);
    expect(res.body.status).toBe('delivered');

    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(409);
    await t.http().post(`/orders/${order.id}/cancel`).set(admin).send({ reason: 'changed my mind' }).expect(409);
    expect(await t.stockOf(product.id)).toBe(8);
    expect(await refundsOf(order.id)).toEqual([]);
    expect(t.notifications.sent).toEqual([]);
  });

  it('only admins can mark delivery, and only for paid orders', async () => {
    const c = await t.customer();
    const p = await t.product('Item', 10000, 5);
    await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: p.id, quantity: 1 }).expect(201);
    const order = (await t.http().post('/orders').set(bearer(c.token)).send({ deliveryAddress: ADDRESS }).expect(201)).body;
    const admin = bearer(await t.adminToken());

    await t.http().post(`/orders/${order.id}/deliver`).set(admin).expect(409); // not paid yet
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    await t.http().post(`/orders/${order.id}/deliver`).set(bearer(c.token)).expect(403);
    await t.http().post(`/orders/${order.id}/deliver`).set(admin).expect(200);
    await t.http().post(`/orders/${order.id}/deliver`).set(admin).expect(409);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(409);
  });
});

describe('cancelling a paid order', () => {
  it('card: refunds through the card gateway, returns stock, notifies the customer', async () => {
    const c = await t.customer('buyer@shop.test');
    const { order, product } = await paidOrder(c.token, 'card');
    expect(await t.stockOf(product.id)).toBe(8);

    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(res.body).toMatchObject({ status: 'cancelled', refund: { method: 'card', amountKopecks: 50000 } });

    expect(await t.stockOf(product.id)).toBe(10);
    expect(cardGateway.refundCalls).toEqual([{ transactionId: expect.stringMatching(/^stub_/), amountKopecks: 50000, currency: 'RUB' }]);
    expect(await paymentsOf(order.id)).toEqual([{ method: 'card', status: 'refunded' }]);
    expect(await refundsOf(order.id)).toEqual([
      { method: 'card', amount_kopecks: '50000', provider_refund_id: expect.stringMatching(/^stub_refund_/) },
    ]);

    expect(t.notifications.sent).toHaveLength(1);
    expect(t.notifications.sent[0]).toMatchObject({ recipient: 'buyer@shop.test', subject: `Order ${order.id} cancelled` });
    expect(t.notifications.sent[0].body).toContain('refund of 500.00 RUB');
    expect(t.notifications.sent[0].body).toContain('card');
  });

  it('PayPal: refunds through PayPal (not the card gateway)', async () => {
    const c = await t.customer();
    const { order, product } = await paidOrder(c.token, 'paypal', 19990, 1);

    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(res.body.refund).toMatchObject({ method: 'paypal', amountKopecks: 19990 });

    expect(cardGateway.refundCalls).toEqual([]);
    expect(await refundsOf(order.id)).toEqual([
      { method: 'paypal', amount_kopecks: '19990', provider_refund_id: expect.stringMatching(/^REF-/) },
    ]);
    expect(await paymentsOf(order.id)).toEqual([{ method: 'paypal', status: 'refunded' }]);
    expect(await t.stockOf(product.id)).toBe(10);
    expect(t.notifications.sent[0].body).toContain('via paypal');
  });

  it('admin can cancel a customer’s paid order; customer gets notified', async () => {
    const c = await t.customer('owner@shop.test');
    const { order } = await paidOrder(c.token, 'card');
    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(await t.adminToken())).send({ reason: 'changed my mind' }).expect(200);
    expect(t.notifications.sent.map((n) => n.recipient)).toEqual(['owner@shop.test']);
  });

  it('is atomic: when the provider declines the refund nothing changes', async () => {
    const c = await t.customer();
    const { order, product } = await paidOrder(c.token, 'card');
    cardGateway.refundsDeclined = true;

    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(409);
    expect(res.body.error.message).toContain('refund declined');

    const fetched = await t.http().get(`/orders/${order.id}`).set(bearer(c.token)).expect(200);
    expect(fetched.body.status).toBe('paid');
    expect(await t.stockOf(product.id)).toBe(8);
    expect(await paymentsOf(order.id)).toEqual([{ method: 'card', status: 'succeeded' }]);
    expect(await refundsOf(order.id)).toEqual([]);
    expect(t.notifications.sent).toEqual([]);
  });

  it('refunds only once', async () => {
    const c = await t.customer();
    const { order } = await paidOrder(c.token, 'card');
    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(409);
    expect(await refundsOf(order.id)).toHaveLength(1);
    expect(cardGateway.refundCalls).toHaveLength(1);
  });
});

describe('cancelling an unpaid order', () => {
  it('does not refund anything but still notifies the customer', async () => {
    const c = await t.customer('unpaid@shop.test');
    const p = await t.product('Item', 700, 3);
    await t.http().post('/cart/items').set(bearer(c.token)).send({ productId: p.id, quantity: 3 }).expect(201);
    const order = (await t.http().post('/orders').set(bearer(c.token)).send({ deliveryAddress: ADDRESS }).expect(201)).body;

    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(res.body.refund).toBeNull();
    expect(await t.stockOf(p.id)).toBe(3);
    expect(cardGateway.refundCalls).toEqual([]);
    expect(t.notifications.sent).toHaveLength(1);
    expect(t.notifications.sent[0].body).not.toContain('refund');
  });
});
