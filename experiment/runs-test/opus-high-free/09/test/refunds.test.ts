import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { STUB_CARDS } from '../src/payment/gateway';
import { PAYPAL_NO_REFUND_PAYER, PayPalClient, StubPayPalClient } from '../src/payment/paypal';
import { dispatchNotifications } from '../src/services/notifications';
import {
  TestContext,
  bearer,
  card,
  createAdmin,
  pendingOrder as placePendingOrder,
  registerCustomer,
  resetData,
  setupTestContext,
  stockOf,
} from './helpers';

/** PayPal client whose next refund call fails like a network timeout. */
class FlakyRefundPayPal implements PayPalClient {
  failNextRefund = false;
  refundCalls = 0;
  constructor(private readonly inner: StubPayPalClient) {}
  createOrder: PayPalClient['createOrder'] = (req, id) => this.inner.createOrder(req, id);
  captureOrder: PayPalClient['captureOrder'] = (id, rid) => this.inner.captureOrder(id, rid);
  voidOrder: PayPalClient['voidOrder'] = (id) => this.inner.voidOrder(id);
  refundCapture: PayPalClient['refundCapture'] = async (id, body, rid) => {
    this.refundCalls++;
    if (this.failNextRefund) {
      this.failNextRefund = false;
      throw new Error('ETIMEDOUT');
    }
    return this.inner.refundCapture(id, body, rid);
  };
}

const REASON = 'Changed my mind';

let ctx: TestContext;
let flaky: FlakyRefundPayPal;

beforeAll(async () => {
  ctx = await setupTestContext({ wrapPayPal: (stub) => (flaky = new FlakyRefundPayPal(stub)) });
});

afterAll(async () => {
  await ctx.pool.end();
});

beforeEach(async () => {
  await resetData(ctx.pool);
  ctx.notifier.clear();
  flaky.failNextRefund = false;
  flaky.refundCalls = 0;
});

const pendingOrder = (price = 15000, qty = 2) => placePendingOrder(ctx, price, qty);

async function paidByCard(cardNumber: string = STUB_CARDS.success) {
  const o = await pendingOrder();
  const pay = await request(ctx.app)
    .post(`/orders/${o.order.id}/pay`)
    .set(bearer(o.customer.token))
    .send({ method: 'card', card: card(cardNumber) })
    .expect(200);
  return { ...o, payment: pay.body.payment as { id: number; transactionId: string } };
}

async function paidByPayPal(payer = 'buyer@paypal.test') {
  const o = await pendingOrder();
  const start = await request(ctx.app)
    .post(`/orders/${o.order.id}/pay`)
    .set(bearer(o.customer.token))
    .send({ method: 'paypal' })
    .expect(201);
  ctx.paypal.approve(start.body.payment.providerOrderId, payer);
  const cap = await request(ctx.app).post(`/orders/${o.order.id}/paypal/capture`).set(bearer(o.customer.token)).expect(200);
  return { ...o, payment: cap.body.payment as { id: number; transactionId: string } };
}

const cancel = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/cancel`).set(bearer(token)).send({ reason: REASON });
const deliver = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/deliver`).set(bearer(token));
const getOrder = async (orderId: number, token: string) =>
  (await request(ctx.app).get(`/orders/${orderId}`).set(bearer(token)).expect(200)).body.order;

describe('delivery', () => {
  it('an admin marks a paid order as delivered and the customer is notified', async () => {
    const { admin, customer, order } = await paidByCard();
    const res = await deliver(order.id, admin.token).expect(200);
    expect(res.body.order.status).toBe('delivered');
    expect(res.body.order.deliveredAt).toBeTruthy();
    expect(ctx.notifier.sent).toEqual([
      expect.objectContaining({ to: customer.user.email, kind: 'order_delivered' }),
    ]);
  });

  it('only admins can mark delivery', async () => {
    const { customer, order } = await paidByCard();
    await deliver(order.id, customer.token).expect(403);
  });

  it('only a paid order can be delivered, and only once', async () => {
    const { admin, customer, order } = await pendingOrder();
    expect((await deliver(order.id, admin.token).expect(409)).body.error.code).toBe('order_not_paid');

    await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(customer.token)).send({ method: 'card', card: card() }).expect(200);
    await deliver(order.id, admin.token).expect(200);
    expect((await deliver(order.id, admin.token).expect(409)).body.error.code).toBe('order_already_delivered');
    await deliver(9999, admin.token).expect(404);

    const other = await pendingOrder();
    await cancel(other.order.id, other.customer.token).expect(200);
    expect((await deliver(other.order.id, admin.token).expect(409)).body.error.code).toBe('order_cancelled');
  });

  it('a delivered order cannot be cancelled, by the customer or by an admin', async () => {
    const { admin, customer, order, product } = await paidByCard();
    await deliver(order.id, admin.token).expect(200);
    const stock = await stockOf(ctx.app, product.id);

    expect((await cancel(order.id, customer.token).expect(409)).body.error.code).toBe('order_delivered');
    expect((await cancel(order.id, admin.token).expect(409)).body.error.code).toBe('order_delivered');
    const after = await getOrder(order.id, customer.token);
    expect(after.status).toBe('delivered');
    expect(after.refunds).toEqual([]);
    expect(await stockOf(ctx.app, product.id)).toBe(stock);
  });

  it('delivered orders can be filtered', async () => {
    const { admin, order } = await paidByCard();
    await deliver(order.id, admin.token).expect(200);
    const res = await request(ctx.app).get('/orders?status=delivered').set(bearer(admin.token)).expect(200);
    expect(res.body.orders.map((o: { id: number }) => o.id)).toEqual([order.id]);
  });
});

describe('cancelling a paid order', () => {
  it('card: refunds to the card, returns stock and notifies the customer', async () => {
    const { customer, order, product, payment } = await paidByCard();
    expect(await stockOf(ctx.app, product.id)).toBe(8);

    const res = await cancel(order.id, customer.token).expect(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refunds[0]).toMatchObject({
      method: 'card',
      status: 'succeeded',
      amountMinor: 30000,
      paymentId: payment.id,
    });
    expect(ctx.cardGateway.isRefunded(payment.transactionId)).toBe(true);
    expect(await stockOf(ctx.app, product.id)).toBe(10);

    const after = await getOrder(order.id, customer.token);
    expect(after.refunds).toHaveLength(1);

    expect(ctx.notifier.sent).toEqual([
      expect.objectContaining({ to: customer.user.email, kind: 'order_cancelled_refunded' }),
    ]);
    expect(ctx.notifier.sent[0].body).toContain('300.00 ₽');
  });

  it('PayPal: refunds through PayPal, not the card gateway', async () => {
    const { customer, order, product, payment } = await paidByPayPal();
    const res = await cancel(order.id, customer.token).expect(200);
    expect(res.body.refunds[0]).toMatchObject({ method: 'paypal', status: 'succeeded', amountMinor: 30000 });
    expect(res.body.refunds[0].providerRefundId).toMatch(/^REF-/);
    expect(ctx.paypal.isRefunded(payment.transactionId)).toBe(true);
    expect(ctx.cardGateway.isRefunded(payment.transactionId)).toBe(false);
    expect(await stockOf(ctx.app, product.id)).toBe(10);
    expect(ctx.notifier.sent.map((m) => m.kind)).toEqual(['order_cancelled_refunded']);
    expect(ctx.notifier.sent[0].body).toContain('PayPal');
  });

  it('an admin can cancel and refund a customer order; the customer is notified', async () => {
    const { admin, customer, order } = await paidByCard();
    const res = await cancel(order.id, admin.token).expect(200);
    expect(res.body.refunds[0].status).toBe('succeeded');
    expect(ctx.notifier.sent).toEqual([expect.objectContaining({ to: customer.user.email })]);
  });

  it('another customer cannot cancel the order', async () => {
    const { order } = await paidByCard();
    const stranger = await registerCustomer(ctx.app);
    await cancel(order.id, stranger.token).expect(404);
  });

  it('cannot be cancelled (and refunded) twice', async () => {
    const { customer, order, product } = await paidByCard();
    await cancel(order.id, customer.token).expect(200);
    expect((await cancel(order.id, customer.token).expect(409)).body.error.code).toBe('order_cancelled');
    expect(await stockOf(ctx.app, product.id)).toBe(10);
    expect((await getOrder(order.id, customer.token)).refunds).toHaveLength(1);
  });

  it('concurrent cancellations refund only once', async () => {
    const { customer, admin, order, product } = await paidByCard();
    const results = await Promise.all([cancel(order.id, customer.token), cancel(order.id, admin.token), cancel(order.id, customer.token)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const { rows } = await ctx.pool.query(`SELECT count(*)::int AS n FROM refunds WHERE order_id = $1`, [order.id]);
    expect(rows[0].n).toBe(1);
    expect(await stockOf(ctx.app, product.id)).toBe(10);
  });

  it('a refused card refund leaves the order paid and stock untouched', async () => {
    const { customer, order, product } = await paidByCard(STUB_CARDS.refundFails);
    const res = await cancel(order.id, customer.token).expect(409);
    expect(res.body.error).toMatchObject({ code: 'refund_failed', details: { reason: 'refund_not_possible' } });

    const after = await getOrder(order.id, customer.token);
    expect(after.status).toBe('paid');
    expect(after.refunds).toEqual([expect.objectContaining({ status: 'failed', failureReason: 'refund_not_possible' })]);
    expect(await stockOf(ctx.app, product.id)).toBe(8);
    expect(ctx.notifier.sent).toEqual([]);
  });

  it('a refused PayPal refund leaves the order paid', async () => {
    const { customer, order } = await paidByPayPal(PAYPAL_NO_REFUND_PAYER);
    const res = await cancel(order.id, customer.token).expect(409);
    expect(res.body.error.details.reason).toBe('refund_not_allowed');
    expect((await getOrder(order.id, customer.token)).status).toBe('paid');
  });

  it('a provider outage during refund changes nothing; the retry refunds exactly once', async () => {
    const { customer, order, product, payment } = await paidByPayPal();
    flaky.failNextRefund = true;
    expect((await cancel(order.id, customer.token).expect(502)).body.error.code).toBe('payment_provider_error');

    let after = await getOrder(order.id, customer.token);
    expect(after.status).toBe('paid');
    expect(after.refunds).toEqual([]);
    expect(await stockOf(ctx.app, product.id)).toBe(8);

    await cancel(order.id, customer.token).expect(200);
    after = await getOrder(order.id, customer.token);
    expect(after.status).toBe('cancelled');
    expect(after.refunds).toHaveLength(1);
    expect(ctx.paypal.isRefunded(payment.transactionId)).toBe(true);
    expect(flaky.refundCalls).toBe(2);
  });
});

describe('notifications', () => {
  it('cancelling an unpaid order notifies the customer without mentioning a refund', async () => {
    const { customer, order } = await pendingOrder();
    const res = await cancel(order.id, customer.token).expect(200);
    expect(res.body.refunds).toEqual([]);
    expect(ctx.notifier.sent).toEqual([expect.objectContaining({ to: customer.user.email, kind: 'order_cancelled' })]);
  });

  it('a notification outage does not block the cancellation; the message is sent on retry', async () => {
    const { customer, order } = await paidByCard();
    ctx.notifier.failNext = 1;
    await cancel(order.id, customer.token).expect(200);
    expect(ctx.notifier.sent).toEqual([]);

    let list = (await request(ctx.app).get('/notifications').set(bearer(customer.token)).expect(200)).body.notifications;
    expect(list).toEqual([expect.objectContaining({ kind: 'order_cancelled_refunded', status: 'pending', attempts: 1 })]);

    expect(await dispatchNotifications(ctx.pool, ctx.notifier)).toBe(1);
    expect(ctx.notifier.sent).toHaveLength(1);
    list = (await request(ctx.app).get('/notifications').set(bearer(customer.token)).expect(200)).body.notifications;
    expect(list[0]).toMatchObject({ status: 'sent', attempts: 2 });

    // Nothing left to send.
    expect(await dispatchNotifications(ctx.pool, ctx.notifier)).toBe(0);
  });

  it('customers only see their own notifications', async () => {
    const { customer, order } = await pendingOrder();
    await cancel(order.id, customer.token).expect(200);
    const other = await registerCustomer(ctx.app);
    const res = await request(ctx.app).get('/notifications').set(bearer(other.token)).expect(200);
    expect(res.body.notifications).toEqual([]);
    const admin = await createAdmin(ctx);
    expect((await request(ctx.app).get('/notifications').set(bearer(admin.token)).expect(200)).body.notifications).toEqual([]);
  });
});
