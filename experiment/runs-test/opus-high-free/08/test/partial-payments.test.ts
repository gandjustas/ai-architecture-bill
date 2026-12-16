import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { STUB_CARDS } from '../src/payment/gateway';
import {
  TestContext,
  bearer,
  card,
  pendingOrder as placePendingOrder,
  resetData,
  setupTestContext,
  stockOf,
} from './helpers';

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
  vi.restoreAllMocks();
});

const REASON = 'Changed my mind';

/** A pending order of 2 × 150.00 ₽ = 300.00 ₽ (no discount). */
const pendingOrder = (price = 15000, qty = 2) => placePendingOrder(ctx, price, qty);

const payByCard = (orderId: number, token: string, amountMinor?: number, number: string = STUB_CARDS.success) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'card', card: card(number), amountMinor });

const startPayPal = (orderId: number, token: string, amountMinor?: number) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'paypal', amountMinor });

async function payByPayPal(orderId: number, token: string, amountMinor?: number) {
  const start = await startPayPal(orderId, token, amountMinor).expect(201);
  ctx.paypal.approve(start.body.payment.providerOrderId);
  return request(ctx.app).post(`/orders/${orderId}/paypal/capture`).set(bearer(token));
}

const cancel = (orderId: number, token: string, reason = REASON) =>
  request(ctx.app).post(`/orders/${orderId}/cancel`).set(bearer(token)).send({ reason });

const getOrder = async (orderId: number, token: string) =>
  (await request(ctx.app).get(`/orders/${orderId}`).set(bearer(token)).expect(200)).body.order;

describe('paying an order in parts', () => {
  it('two card payments: the order stays pending until the payments cover the total', async () => {
    const { customer, order } = await pendingOrder();

    const first = await payByCard(order.id, customer.token, 10000).expect(200);
    expect(first.body.payment).toMatchObject({ method: 'card', status: 'succeeded', amountMinor: 10000 });
    expect(first.body.order).toMatchObject({ status: 'pending', paidMinor: 10000, remainingMinor: 20000, paidAt: null });

    // Without an amount the payment takes whatever is still to be paid.
    const second = await payByCard(order.id, customer.token).expect(200);
    expect(second.body.payment.amountMinor).toBe(20000);
    expect(second.body.order).toMatchObject({ status: 'paid', paidMinor: 30000, remainingMinor: 0 });
    expect(second.body.order.paidAt).toBeTruthy();

    const { payments } = (await request(ctx.app).get(`/orders/${order.id}/payments`).set(bearer(customer.token)).expect(200)).body;
    expect(payments.map((p: { status: string; amountMinor: number }) => [p.status, p.amountMinor])).toEqual([
      ['succeeded', 10000],
      ['succeeded', 20000],
    ]);

    await payByCard(order.id, customer.token, 100).expect(409);
  });

  it('a card payment and a PayPal payment together pay the order', async () => {
    const { customer, order } = await pendingOrder();
    await payByCard(order.id, customer.token, 12345).expect(200);

    const start = await startPayPal(order.id, customer.token).expect(201);
    expect(start.body.payment).toMatchObject({ method: 'paypal', status: 'pending', amountMinor: 17655 });
    expect(ctx.paypal.getStubOrder(start.body.payment.providerOrderId)!.amount.value).toBe('176.55');
    expect(start.body.order.status).toBe('pending');

    ctx.paypal.approve(start.body.payment.providerOrderId);
    const cap = await request(ctx.app).post(`/orders/${order.id}/paypal/capture`).set(bearer(customer.token)).expect(200);
    expect(cap.body.payment).toMatchObject({ status: 'succeeded', amountMinor: 17655 });
    expect(cap.body.order).toMatchObject({ status: 'paid', paidMinor: 30000, remainingMinor: 0 });
  });

  it('a PayPal part first, then the rest by card', async () => {
    const { customer, order } = await pendingOrder();
    const cap = await payByPayPal(order.id, customer.token, 5000);
    expect(cap.status).toBe(200);
    expect(cap.body.order).toMatchObject({ status: 'pending', paidMinor: 5000 });

    const rest = await payByCard(order.id, customer.token).expect(200);
    expect(rest.body.payment.amountMinor).toBe(25000);
    expect(rest.body.order.status).toBe('paid');
  });

  it('a declined part does not count towards the order', async () => {
    const { customer, order } = await pendingOrder();
    await payByCard(order.id, customer.token, 10000).expect(200);
    const declined = await payByCard(order.id, customer.token, 20000, STUB_CARDS.declined).expect(402);
    expect(declined.body.error.code).toBe('payment_declined');

    const o = await getOrder(order.id, customer.token);
    expect(o).toMatchObject({ status: 'pending', paidMinor: 10000, remainingMinor: 20000 });
    await payByCard(order.id, customer.token, 20000).expect(200);
  });

  it('rejects zero, negative and fractional amounts', async () => {
    const { customer, order } = await pendingOrder();
    for (const amountMinor of [0, -100, 10.5]) {
      const res = await payByCard(order.id, customer.token, amountMinor).expect(400);
      expect(res.body.error.code).toBe('validation_error');
    }
  });
});

describe('overpayment is not allowed', () => {
  it('a card payment above the remaining amount is refused before charging the card', async () => {
    const { customer, order } = await pendingOrder();
    const tooMuch = await payByCard(order.id, customer.token, 30001).expect(409);
    expect(tooMuch.body.error).toMatchObject({
      code: 'overpayment',
      details: { amountMinor: 30001, totalMinor: 30000, paidMinor: 0, remainingMinor: 30000, currency: 'RUB' },
    });

    await payByCard(order.id, customer.token, 20000).expect(200);
    const again = await payByCard(order.id, customer.token, 10001).expect(409);
    expect(again.body.error).toMatchObject({ code: 'overpayment', details: { remainingMinor: 10000 } });

    const { payments } = (await request(ctx.app).get(`/orders/${order.id}/payments`).set(bearer(customer.token)).expect(200)).body;
    expect(payments).toHaveLength(1);
    expect((await getOrder(order.id, customer.token)).paidMinor).toBe(20000);
  });

  it('a PayPal checkout above the remaining amount is refused', async () => {
    const { customer, order } = await pendingOrder();
    await payByCard(order.id, customer.token, 25000).expect(200);
    const res = await startPayPal(order.id, customer.token, 5001).expect(409);
    expect(res.body.error).toMatchObject({ code: 'overpayment', details: { remainingMinor: 5000 } });
  });

  it('a card payment voids a PayPal checkout that no longer fits, so it can never be captured', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token, 20000).expect(201);
    ctx.paypal.approve(start.body.payment.providerOrderId);

    // 15000 by card leaves 15000: the 20000 checkout would overpay.
    await payByCard(order.id, customer.token, 15000).expect(200);
    const cap = await request(ctx.app).post(`/orders/${order.id}/paypal/capture`).set(bearer(customer.token)).expect(409);
    expect(cap.body.error.code).toBe('no_pending_paypal_payment');
    expect(ctx.paypal.getStubOrder(start.body.payment.providerOrderId)!.status).not.toBe('COMPLETED');

    const o = await getOrder(order.id, customer.token);
    expect(o).toMatchObject({ status: 'pending', paidMinor: 15000, remainingMinor: 15000 });
    expect(o.payments.map((p: { method: string; status: string }) => `${p.method}:${p.status}`)).toEqual([
      'paypal:voided',
      'card:succeeded',
    ]);

    const rest = await payByPayPal(order.id, customer.token);
    expect(rest.status).toBe(200);
    expect(rest.body.order).toMatchObject({ status: 'paid', paidMinor: 30000 });
  });

  it('a PayPal checkout that still fits survives a card payment', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token, 10000).expect(201);
    await payByCard(order.id, customer.token, 20000).expect(200);
    ctx.paypal.approve(start.body.payment.providerOrderId);
    const cap = await request(ctx.app).post(`/orders/${order.id}/paypal/capture`).set(bearer(customer.token)).expect(200);
    expect(cap.body.order).toMatchObject({ status: 'paid', paidMinor: 30000 });
  });

  it('a stale checkout is never captured even if it was not voided', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token, 20000).expect(201);
    ctx.paypal.approve(start.body.payment.providerOrderId);
    // Simulate an inconsistency: the order got paid in part behind the checkout's back.
    await ctx.pool.query('UPDATE orders SET paid_minor = 15000 WHERE id = $1', [order.id]);

    const cap = await request(ctx.app).post(`/orders/${order.id}/paypal/capture`).set(bearer(customer.token)).expect(409);
    expect(cap.body.error).toMatchObject({ code: 'overpayment', details: { amountMinor: 20000, remainingMinor: 15000 } });
    expect(ctx.paypal.getStubOrder(start.body.payment.providerOrderId)!.status).not.toBe('COMPLETED');
    const { payments } = (await request(ctx.app).get(`/orders/${order.id}/payments`).set(bearer(customer.token)).expect(200)).body;
    expect(payments[0].status).toBe('voided');
  });

  it('parallel payments cannot together exceed the total', async () => {
    const { customer, order } = await pendingOrder();
    const results = await Promise.all([
      payByCard(order.id, customer.token, 20000),
      payByCard(order.id, customer.token, 20000),
      payByCard(order.id, customer.token, 20000),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await getOrder(order.id, customer.token)).paidMinor).toBe(20000);
  });

  it('the database refuses an overpaid order and a paid order that is not paid in full', async () => {
    const { order } = await pendingOrder();
    await expect(ctx.pool.query('UPDATE orders SET paid_minor = total_minor + 1 WHERE id = $1', [order.id])).rejects.toThrow(
      /orders_no_overpayment_check/,
    );
    await expect(
      ctx.pool.query(`UPDATE orders SET status = 'paid', paid_minor = total_minor - 1 WHERE id = $1`, [order.id]),
    ).rejects.toThrow(/orders_paid_in_full_check/);
  });
});

describe('PayPal checkout for a part', () => {
  it('asking again resumes the checkout; a different amount replaces it', async () => {
    const { customer, order } = await pendingOrder();
    const first = await startPayPal(order.id, customer.token, 10000).expect(201);
    const resumed = await startPayPal(order.id, customer.token).expect(200);
    expect(resumed.body.payment.id).toBe(first.body.payment.id);
    const same = await startPayPal(order.id, customer.token, 10000).expect(200);
    expect(same.body.payment.id).toBe(first.body.payment.id);

    const replaced = await startPayPal(order.id, customer.token, 5000).expect(201);
    expect(replaced.body.payment).toMatchObject({ amountMinor: 5000, status: 'pending' });
    expect(replaced.body.payment.id).not.toBe(first.body.payment.id);

    const o = await getOrder(order.id, customer.token);
    expect(o.payments.map((p: { status: string; amountMinor: number }) => [p.status, p.amountMinor])).toEqual([
      ['voided', 10000],
      ['pending', 5000],
    ]);
  });
});

describe('minimum order amount with partial payments', () => {
  it('still applies to the order total, not to each part', async () => {
    const small = await pendingOrder(2500, 2); // 50.00 ₽ < 100 ₽
    const res = await payByCard(small.order.id, small.customer.token, 1000).expect(422);
    expect(res.body.error.code).toBe('amount_below_minimum');

    const { customer, order } = await pendingOrder(); // 300.00 ₽
    await payByCard(order.id, customer.token, 50).expect(200);
    await payByCard(order.id, customer.token).expect(200);
  });
});

describe('cancelling an order paid in parts', () => {
  it('refunds every successful payment through its own provider', async () => {
    const { customer, order, product } = await pendingOrder();
    const p1 = (await payByCard(order.id, customer.token, 10000).expect(200)).body.payment;
    const p2 = (await payByPayPal(order.id, customer.token, 15000)).body.payment;
    const p3 = (await payByCard(order.id, customer.token).expect(200)).body.payment;
    expect(p3.amountMinor).toBe(5000);
    expect(await stockOf(ctx.app, product.id)).toBe(8);

    const res = await cancel(order.id, customer.token).expect(200);
    expect(res.body.order).toMatchObject({ status: 'cancelled', paidMinor: 30000, refundedMinor: 30000, remainingMinor: 0 });
    expect(res.body.refunds.map((r: { paymentId: number; method: string; amountMinor: number; status: string; reason: string }) =>
      [r.paymentId, r.method, r.amountMinor, r.status, r.reason],
    )).toEqual([
      [p1.id, 'card', 10000, 'succeeded', REASON],
      [p2.id, 'paypal', 15000, 'succeeded', REASON],
      [p3.id, 'card', 5000, 'succeeded', REASON],
    ]);
    expect(ctx.cardGateway.isRefunded(p1.transactionId)).toBe(true);
    expect(ctx.cardGateway.isRefunded(p3.transactionId)).toBe(true);
    expect(ctx.paypal.isRefunded(p2.transactionId)).toBe(true);
    expect(await stockOf(ctx.app, product.id)).toBe(10);

    expect(ctx.notifier.sent).toHaveLength(1);
    expect(ctx.notifier.sent[0].kind).toBe('order_cancelled_refunded');
    expect(ctx.notifier.sent[0].body).toContain('Деньги (100.00 ₽) возвращены на банковскую карту.');
    expect(ctx.notifier.sent[0].body).toContain('Деньги (150.00 ₽) возвращены на PayPal.');
    expect(ctx.notifier.sent[0].body).toContain('Деньги (50.00 ₽) возвращены на банковскую карту.');
  });

  it('a partly paid (still pending) order is cancelled with a refund of what was paid', async () => {
    const { customer, order, product } = await pendingOrder();
    const part = (await payByCard(order.id, customer.token, 7000).expect(200)).body.payment;
    const checkout = await startPayPal(order.id, customer.token).expect(201);

    const res = await cancel(order.id, customer.token).expect(200);
    expect(res.body.order).toMatchObject({ status: 'cancelled', paidMinor: 7000, refundedMinor: 7000 });
    expect(res.body.refunds).toEqual([expect.objectContaining({ paymentId: part.id, amountMinor: 7000, status: 'succeeded' })]);
    expect(ctx.cardGateway.isRefunded(part.transactionId)).toBe(true);
    expect(ctx.paypal.getStubOrder(checkout.body.payment.providerOrderId)!.status).toBe('VOIDED');
    expect(await stockOf(ctx.app, product.id)).toBe(10);
  });

  it('an unpaid order is cancelled without refunds', async () => {
    const { customer, order } = await pendingOrder();
    const res = await cancel(order.id, customer.token).expect(200);
    expect(res.body.refunds).toEqual([]);
    expect(ctx.notifier.sent[0].kind).toBe('order_cancelled');
  });

  it('when one refund fails the cancellation stays in progress; retrying refunds only the rest', async () => {
    const { admin, customer, order, product } = await pendingOrder();
    const cardPart = (await payByCard(order.id, customer.token, 10000).expect(200)).body.payment;
    const paypalPart = (await payByPayPal(order.id, customer.token)).body.payment;

    vi.spyOn(ctx.cardGateway, 'refund').mockResolvedValueOnce({ status: 'failed', reason: 'gateway_unavailable' });
    const failed = await cancel(order.id, customer.token, 'Found it cheaper').expect(409);
    expect(failed.body.error).toMatchObject({
      code: 'refund_failed',
      details: { reason: 'gateway_unavailable', cancellationInProgress: true },
    });
    expect(failed.body.error.details.refunds.map((r: { method: string; status: string }) => `${r.method}:${r.status}`)).toEqual([
      'card:failed',
      'paypal:succeeded',
    ]);
    expect(ctx.paypal.isRefunded(paypalPart.transactionId)).toBe(true);
    expect(ctx.cardGateway.isRefunded(cardPart.transactionId)).toBe(false);
    expect(ctx.notifier.sent).toEqual([]);

    // The order is frozen until the cancellation is finished.
    const frozen = await getOrder(order.id, customer.token);
    expect(frozen).toMatchObject({ status: 'paid', refundedMinor: 20000, cancellationReason: 'Found it cheaper' });
    expect(frozen.cancellationRequestedAt).toBeTruthy();
    expect(await stockOf(ctx.app, product.id)).toBe(8);
    const deliver = await request(ctx.app).post(`/orders/${order.id}/deliver`).set(bearer(admin.token)).expect(409);
    expect(deliver.body.error.code).toBe('cancellation_in_progress');
    const assembly = await request(ctx.app).post(`/orders/${order.id}/assembly/start`).set(bearer(admin.token)).expect(409);
    expect(assembly.body.error.code).toBe('cancellation_in_progress');

    // Retry: only the card payment is refunded now; the first reason is kept.
    const done = await cancel(order.id, customer.token, 'Another reason').expect(200);
    expect(done.body.order).toMatchObject({
      status: 'cancelled',
      refundedMinor: 30000,
      cancellationReason: 'Found it cheaper',
    });
    expect(done.body.refunds.map((r: { method: string; amountMinor: number }) => `${r.method}:${r.amountMinor}`).sort()).toEqual([
      'card:10000',
      'paypal:20000',
    ]);
    expect(ctx.cardGateway.isRefunded(cardPart.transactionId)).toBe(true);
    expect(ctx.cardGateway.getRefundReason(cardPart.transactionId)).toBe('Found it cheaper');
    expect(await stockOf(ctx.app, product.id)).toBe(10);

    const { rows } = await ctx.pool.query(
      `SELECT method, status FROM refunds WHERE order_id = $1 ORDER BY id`,
      [order.id],
    );
    expect(rows.map((r) => `${r.method}:${r.status}`)).toEqual(['card:failed', 'paypal:succeeded', 'card:succeeded']);
    expect(ctx.notifier.sent).toHaveLength(1);
    expect(ctx.notifier.sent[0].body).toContain('Причина: Found it cheaper');
  });

  it('a partly paid order frozen by a failed refund cannot take new payments', async () => {
    const { customer, order } = await pendingOrder();
    await payByCard(order.id, customer.token, 10000).expect(200);
    await payByPayPal(order.id, customer.token, 5000);
    vi.spyOn(ctx.cardGateway, 'refund').mockResolvedValueOnce({ status: 'failed', reason: 'gateway_unavailable' });
    await cancel(order.id, customer.token).expect(409);

    const pay = await payByCard(order.id, customer.token, 1000).expect(409);
    expect(pay.body.error.code).toBe('cancellation_in_progress');
    await cancel(order.id, customer.token).expect(200);
  });

  it('when no refund goes through, nothing changes and the order can still be paid', async () => {
    const { customer, order } = await pendingOrder();
    await payByCard(order.id, customer.token, 10000, STUB_CARDS.refundFails).expect(200);
    const res = await cancel(order.id, customer.token).expect(409);
    expect(res.body.error).toMatchObject({ code: 'refund_failed', details: { cancellationInProgress: false } });

    const o = await getOrder(order.id, customer.token);
    expect(o).toMatchObject({ status: 'pending', paidMinor: 10000, refundedMinor: 0, cancellationRequestedAt: null, cancellationReason: null });
    await payByCard(order.id, customer.token).expect(200);
  });
});
