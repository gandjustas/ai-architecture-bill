import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Order } from '../src/orders/domain/order';
import { DomainError } from '../src/shared/domain/errors';
import { bearer, DECLINED_CARD, setupTestApp, VALID_CARD, ADDRESS } from './helpers';

const now = new Date();
const place = (total = 300_00) =>
  Order.place({
    deliveryAddress: { region: 'MOSCOW', city: 'Moscow', street: 'Tverskaya 1' },
    id: 'o',
    customerId: 'c',
    lines: [{ productId: 'p', productName: 'P', unitPriceKopecks: total, quantity: 1, currency: 'RUB' }],
    now,
  });

describe('partial payments (domain)', () => {
  it('order becomes paid when payments cover the total', () => {
    const o = place();
    expect(o.recordPayment(100_00, now)).toEqual({ fullyPaid: false });
    expect(o).toMatchObject({ status: 'pending_payment', paidKopecks: 100_00, remainingKopecks: 200_00 });
    expect(o.recordPayment(200_00, now)).toEqual({ fullyPaid: true });
    expect(o).toMatchObject({ status: 'paid', paidKopecks: 300_00, remainingKopecks: 0 });
  });

  it('overpayment is rejected', () => {
    const o = place();
    o.recordPayment(250_00, now);
    expect(() => o.recordPayment(50_01, now)).toThrow(/exceeds the outstanding amount 50.00 RUB/);
    expect(o.paidKopecks).toBe(250_00);
  });

  it('payment amount must be a positive integer', () => {
    expect(() => place().recordPayment(0, now)).toThrow(DomainError);
    expect(() => place().recordPayment(1.5, now)).toThrow(DomainError);
  });

  it('a partially paid order requires a refund on cancellation', () => {
    const o = place();
    o.recordPayment(10_00, now);
    expect(o.cancel('no longer needed', now)).toMatchObject({ refundRequired: true });
  });
});

describe('partial payments (API)', () => {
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

  async function placeOrder(token: string, totalKopecks = 1000_00) {
    const p = await t.product('Item', totalKopecks, 10);
    await t.http().post('/cart/items').set(bearer(token)).send({ productId: p.id, quantity: 1 }).expect(201);
    return { order: (await t.http().post('/orders').set(bearer(token)).send({ deliveryAddress: ADDRESS }).expect(201)).body, product: p };
  }
  const pay = (token: string, orderId: string, body: object) => t.http().post(`/orders/${orderId}/pay`).set(bearer(token)).send(body);
  const orderOf = async (token: string, id: string) => (await t.http().get(`/orders/${id}`).set(bearer(token)).expect(200)).body;

  it('pays an order in several card payments; paid only when fully covered', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);

    const p1 = await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 300_00 }).expect(201);
    expect(p1.body).toMatchObject({ amountKopecks: 300_00, status: 'succeeded' });
    expect(await orderOf(c.token, order.id)).toMatchObject({ status: 'pending_payment', paidKopecks: 300_00, remainingKopecks: 700_00 });

    await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 400_00 }).expect(201);
    expect((await orderOf(c.token, order.id)).status).toBe('pending_payment');

    // without amount: pays the outstanding rest
    const p3 = await pay(c.token, order.id, VALID_CARD).expect(201);
    expect(p3.body.amountKopecks).toBe(300_00);
    expect(await orderOf(c.token, order.id)).toMatchObject({ status: 'paid', paidKopecks: 1000_00, remainingKopecks: 0 });

    const payments = await t.http().get(`/orders/${order.id}/payments`).set(bearer(c.token)).expect(200);
    expect(payments.body.map((p: any) => p.amountKopecks).sort()).toEqual([300_00, 300_00, 400_00].sort());
  });

  it('mixes card and PayPal payments', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 600_00 }).expect(201);
    const pp = await pay(c.token, order.id, { method: 'paypal' }).expect(202);
    expect(pp.body.amountKopecks).toBe(400_00);
    await t.http().post(`/payments/${pp.body.id}/capture`).set(bearer(c.token)).expect(201);
    expect(await orderOf(c.token, order.id)).toMatchObject({ status: 'paid', paidKopecks: 1000_00 });
  });

  it('overpayment is rejected (422) and nothing is charged', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 1000_01 }).expect(422);
    await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 900_00 }).expect(201);
    const res = await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 200_00 }).expect(422);
    expect(res.body.error.message).toContain('100.00 RUB');
    await pay(c.token, order.id, { method: 'paypal', amountKopecks: 100_01 }).expect(422);
    const payments = await t.http().get(`/orders/${order.id}/payments`).set(bearer(c.token)).expect(200);
    expect(payments.body).toHaveLength(1);
  });

  it('invalid amounts are rejected', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 0 }).expect(400);
    await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 10.5 }).expect(400);
    await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: '100' }).expect(400);
  });

  it('a pending PayPal payment that would overpay is declined at capture', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    const pp = await pay(c.token, order.id, { method: 'paypal', amountKopecks: 500_00 }).expect(202);
    await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 700_00 }).expect(201);
    const capture = await t.http().post(`/payments/${pp.body.id}/capture`).set(bearer(c.token)).expect(402);
    expect(capture.body).toMatchObject({ status: 'declined', failureReason: expect.stringContaining('outstanding') });
    expect(await orderOf(c.token, order.id)).toMatchObject({ paidKopecks: 700_00, remainingKopecks: 300_00 });
  });

  it('declined part payment does not count', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    await pay(c.token, order.id, { ...DECLINED_CARD, amountKopecks: 500_00 }).expect(402);
    expect((await orderOf(c.token, order.id)).paidKopecks).toBe(0);
  });

  it('cancelling refunds every successful payment through its own provider', async () => {
    const c = await t.customer('parts@shop.test');
    const { order, product } = await placeOrder(c.token);
    await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 250_00 }).expect(201);
    await pay(c.token, order.id, { ...DECLINED_CARD, amountKopecks: 100_00 }).expect(402);
    const pp = await pay(c.token, order.id, { method: 'paypal', amountKopecks: 350_00 }).expect(202);
    await t.http().post(`/payments/${pp.body.id}/capture`).set(bearer(c.token)).expect(201);

    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'too slow' }).expect(200);
    expect(res.body.refund).toMatchObject({ method: 'mixed', amountKopecks: 600_00, currency: 'RUB', reason: 'too slow' });
    expect(res.body.refund.refunds.map((r: any) => [r.method, r.amountKopecks]).sort()).toEqual([
      ['card', 250_00],
      ['paypal', 350_00],
    ]);

    const rows = (await t.db.query('SELECT method, amount_kopecks FROM refunds WHERE order_id = $1 ORDER BY method', [order.id])).rows;
    expect(rows).toEqual([
      { method: 'card', amount_kopecks: '25000' },
      { method: 'paypal', amount_kopecks: '35000' },
    ]);
    const statuses = (await t.db.query('SELECT status FROM payments WHERE order_id = $1 ORDER BY status', [order.id])).rows;
    expect(statuses.map((s: any) => s.status)).toEqual(['declined', 'refunded', 'refunded']);
    expect(await t.stockOf(product.id)).toBe(10);
    expect(t.notifications.sent[0].body).toContain('refund of 600.00 RUB has been issued via card, paypal');
  });

  it('fully paid order with several payments refunds all of them', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    await pay(c.token, order.id, { ...VALID_CARD, amountKopecks: 500_00 }).expect(201);
    await pay(c.token, order.id, VALID_CARD).expect(201);
    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'gift' }).expect(200);
    expect(res.body.refund).toMatchObject({ method: 'card', amountKopecks: 1000_00 });
    expect(res.body.refund.refunds).toHaveLength(2);
  });

  it('unpaid order cancellation refunds nothing', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    const res = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'x' }).expect(200);
    expect(res.body.refund).toBeNull();
  });
});
