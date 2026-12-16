import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StubPaymentGateway } from '../src/payment';
import { PayPalApiError, StubPayPalClient } from '../src/paypal';
import {
  bearer,
  createProduct,
  loginAdmin,
  PUBLIC_BASE_URL,
  registerCustomer,
  setupTestApp,
  stockOf,
  VALID_CARD, ADDRESS } from './helpers';

const cardGateway = new StubPaymentGateway();
const paypal = new StubPayPalClient(PUBLIC_BASE_URL);
const ctx = setupTestApp({ paymentGateway: cardGateway, paypalClient: paypal });

afterEach(() => {
  vi.restoreAllMocks();
});

/** Creates an order for 3 × 5000 kopecks (150 ₽, above the 100 ₽ payment minimum) and pays it with the given method. */
async function paidOrder(method: 'card' | 'paypal') {
  const admin = await loginAdmin(ctx);
  const product = await createProduct(ctx, admin.token, { priceKopecks: 5000, stock: 10 });
  const buyer = await registerCustomer(ctx);
  await request(ctx.app).post('/cart/items').set(bearer(buyer.token)).send({ productId: product.id, quantity: 3 });
  const order = (await request(ctx.app).post('/orders').set(bearer(buyer.token)).send({ shippingAddress: ADDRESS })).body.order;
  if (method === 'card') {
    const r = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send(VALID_CARD);
    expect(r.status).toBe(200);
  } else {
    const { paypalOrderId, approveUrl } = (
      await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send({ method: 'paypal' })
    ).body.payment;
    await request(ctx.app).get(approveUrl.replace(PUBLIC_BASE_URL, ''));
    const r = await request(ctx.app)
      .post(`/orders/${order.id}/pay/paypal/capture`)
      .set(bearer(buyer.token))
      .send({ paypalOrderId });
    expect(r.status).toBe(200);
  }
  expect(await stockOf(ctx, product.id)).toBe(7);
  return { admin, buyer, product, order };
}

const cancel = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/cancel`).set(bearer(token)).send({ reason: 'Changed my mind' });
const deliver = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/deliver`).set(bearer(token));

async function paymentRow(orderId: number) {
  const { rows } = await ctx.pool.query("SELECT * FROM payments WHERE order_id = $1 AND status <> 'cancelled'", [orderId]);
  return rows[0];
}

describe('delivery status', () => {
  it('admin marks a paid order as delivered', async () => {
    const { admin, buyer, order } = await paidOrder('card');
    const res = await deliver(order.id, admin.token);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('delivered');
    expect(res.body.order.deliveredAt).not.toBeNull();
    const mine = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(buyer.token));
    expect(mine.body.order.status).toBe('delivered');
  });

  it('only admins can mark delivery, and only for paid orders', async () => {
    const { admin, buyer, order } = await paidOrder('card');
    expect((await deliver(order.id, buyer.token)).status).toBe(403);

    // An unpaid order cannot be delivered.
    const p = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 1 });
    await request(ctx.app).post('/cart/items').set(bearer(buyer.token)).send({ productId: p.id, quantity: 1 });
    const pending = (await request(ctx.app).post('/orders').set(bearer(buyer.token)).send({ shippingAddress: ADDRESS })).body.order;
    expect((await deliver(pending.id, admin.token)).status).toBe(409);

    // Cannot deliver twice or deliver a cancelled order.
    expect((await deliver(order.id, admin.token)).status).toBe(200);
    expect((await deliver(order.id, admin.token)).status).toBe(409);
    await cancel(pending.id, buyer.token);
    expect((await deliver(pending.id, admin.token)).status).toBe(409);
    expect((await deliver(999999, admin.token)).status).toBe(404);
  });

  it('a delivered order cannot be cancelled by the buyer or the admin', async () => {
    const { admin, buyer, product, order } = await paidOrder('card');
    await deliver(order.id, admin.token);
    const refundSpy = vi.spyOn(cardGateway, 'refund');

    for (const token of [buyer.token, admin.token]) {
      const res = await cancel(order.id, token);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('already_delivered');
    }
    expect(refundSpy).not.toHaveBeenCalled();
    expect(await stockOf(ctx, product.id)).toBe(7);
    expect((await paymentRow(order.id)).status).toBe('succeeded');
    expect(ctx.notifier.sent).toHaveLength(0);
  });
});

describe('cancelling a paid order', () => {
  it('card payment is refunded through the card gateway; stock returned; buyer notified', async () => {
    const { buyer, product, order } = await paidOrder('card');
    const cardSpy = vi.spyOn(cardGateway, 'refund');
    const paypalSpy = vi.spyOn(paypal, 'refundCapture');
    const payment = await paymentRow(order.id);

    const res = await cancel(order.id, buyer.token);
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: 'cancelled', paymentMethod: 'card' });
    expect(res.body.order.refundedAt).not.toBeNull();
    expect(res.body.refunds).toMatchObject([{ method: 'card', amountKopecks: 15000 }]);
    expect(res.body.refunds[0].providerRef).toMatch(/^stub_re_/);

    expect(cardSpy).toHaveBeenCalledTimes(1);
    expect(cardSpy.mock.calls[0][0]).toMatchObject({ transactionId: payment.transaction_id, amountKopecks: 15000 });
    expect(paypalSpy).not.toHaveBeenCalled();

    expect(await stockOf(ctx, product.id)).toBe(10);
    expect((await paymentRow(order.id)).status).toBe('refunded');
    const { rows } = await ctx.pool.query('SELECT * FROM refunds WHERE order_id = $1', [order.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ method: 'card', status: 'succeeded', amount_kopecks: 15000 });

    expect(ctx.notifier.sent).toHaveLength(1);
    expect(ctx.notifier.sent[0]).toMatchObject({
      userId: buyer.id,
      email: buyer.email,
      type: 'order_cancelled',
      data: { orderId: order.id, refunds: [{ method: 'card', amountKopecks: 15000 }] },
    });
    expect(ctx.notifier.sent[0].body).toContain('150.00');
  });

  it('PayPal payment is refunded through PayPal using the capture id', async () => {
    const { buyer, product, order } = await paidOrder('paypal');
    const cardSpy = vi.spyOn(cardGateway, 'refund');
    const paypalSpy = vi.spyOn(paypal, 'refundCapture');
    const payment = await paymentRow(order.id);

    const res = await cancel(order.id, buyer.token);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refunds).toMatchObject([{ method: 'paypal', amountKopecks: 15000 }]);
    expect(res.body.refunds[0].providerRef).toMatch(/^REF-/);

    expect(cardSpy).not.toHaveBeenCalled();
    expect(paypalSpy).toHaveBeenCalledTimes(1);
    const [captureId, body] = paypalSpy.mock.calls[0];
    expect(captureId).toBe(payment.transaction_id);
    expect(captureId).toMatch(/^CAP-/);
    expect(body.amount).toEqual({ currency_code: 'RUB', value: '150.00' });

    expect(await stockOf(ctx, product.id)).toBe(10);
    expect(ctx.notifier.sent).toHaveLength(1);
    expect(ctx.notifier.sent[0].data).toMatchObject({ refunds: [{ method: 'paypal', amountKopecks: 15000 }] });
  });

  it('admin can cancel a paid order; the buyer (not the admin) is notified', async () => {
    const { admin, buyer, order } = await paidOrder('card');
    const res = await cancel(order.id, admin.token);
    expect(res.status).toBe(200);
    expect(res.body.refunds[0].method).toBe('card');
    expect(ctx.notifier.sent.map((n) => n.email)).toEqual([buyer.email]);
  });

  it('another customer cannot cancel a paid order', async () => {
    const { order } = await paidOrder('card');
    const other = await registerCustomer(ctx);
    expect((await cancel(order.id, other.token)).status).toBe(404);
  });

  it('a failed refund leaves the order paid and stock untouched', async () => {
    const { buyer, product, order } = await paidOrder('card');
    vi.spyOn(cardGateway, 'refund').mockResolvedValueOnce({ success: false, reason: 'Gateway unavailable' });

    const res = await cancel(order.id, buyer.token);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('refund_failed');

    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(buyer.token));
    expect(after.body.order).toMatchObject({ status: 'paid', refundedAt: null });
    expect(await stockOf(ctx, product.id)).toBe(7);
    expect((await paymentRow(order.id)).status).toBe('succeeded');
    const { rows } = await ctx.pool.query('SELECT status, error FROM refunds WHERE order_id = $1', [order.id]);
    expect(rows).toEqual([{ status: 'failed', error: 'Gateway unavailable' }]);
    expect(ctx.notifier.sent).toHaveLength(0);

    // Retrying once the gateway is back succeeds.
    const retry = await cancel(order.id, buyer.token);
    expect(retry.status).toBe(200);
    expect(await stockOf(ctx, product.id)).toBe(10);
  });

  it('a failed PayPal refund leaves the order paid', async () => {
    const { buyer, product, order } = await paidOrder('paypal');
    vi.spyOn(paypal, 'refundCapture').mockRejectedValueOnce(
      new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', [{ issue: 'REFUND_NOT_ALLOWED' }]),
    );
    const res = await cancel(order.id, buyer.token);
    expect(res.status).toBe(502);
    expect(res.body.error.message).toContain('REFUND_NOT_ALLOWED');
    expect(await stockOf(ctx, product.id)).toBe(7);
  });

  it('concurrent cancellations refund exactly once and return stock once', async () => {
    const { admin, buyer, product, order } = await paidOrder('card');
    const spy = vi.spyOn(cardGateway, 'refund');
    const results = await Promise.all([cancel(order.id, buyer.token), cancel(order.id, buyer.token), cancel(order.id, admin.token)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await stockOf(ctx, product.id)).toBe(10);
    expect(ctx.notifier.sent).toHaveLength(1);
  });

  it('a cancelled (refunded) order cannot be cancelled again or delivered', async () => {
    const { admin, buyer, order } = await paidOrder('paypal');
    expect((await cancel(order.id, buyer.token)).status).toBe(200);
    expect((await cancel(order.id, buyer.token)).status).toBe(409);
    expect((await deliver(order.id, admin.token)).status).toBe(409);
  });

  it('a notification failure does not undo the cancellation', async () => {
    const { buyer, product, order } = await paidOrder('card');
    vi.spyOn(ctx.notifier, 'send').mockRejectedValueOnce(new Error('SMTP down'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await cancel(order.id, buyer.token);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(await stockOf(ctx, product.id)).toBe(10);
  });
});

describe('cancelling an unpaid order', () => {
  it('notifies the buyer without a refund', async () => {
    const admin = await loginAdmin(ctx);
    const p = await createProduct(ctx, admin.token, { priceKopecks: 250, stock: 2 });
    const buyer = await registerCustomer(ctx);
    await request(ctx.app).post('/cart/items').set(bearer(buyer.token)).send({ productId: p.id, quantity: 2 });
    const order = (await request(ctx.app).post('/orders').set(bearer(buyer.token)).send({ shippingAddress: ADDRESS })).body.order;
    const spy = vi.spyOn(cardGateway, 'refund');

    const res = await cancel(order.id, buyer.token);
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    expect(await stockOf(ctx, p.id)).toBe(2);
    expect(ctx.notifier.sent).toHaveLength(1);
    expect(ctx.notifier.sent[0].data).toMatchObject({ orderId: order.id, refunds: [] });
  });
});

describe('stub refund APIs', () => {
  it('card stub refund is idempotent and cannot exceed the charge', async () => {
    const gw = new StubPaymentGateway();
    const card = { number: '4242424242424242', expMonth: 1, expYear: 2099, cvc: '123' };
    const charge = await gw.charge({ amountKopecks: 1000, currency: 'RUB', card, description: 'x' });
    if (!charge.success) throw new Error('charge failed');
    const req = { transactionId: charge.transactionId, amountKopecks: 1000, currency: 'RUB' as const, reason: 'test', idempotencyKey: 'k1' };
    const a = await gw.refund(req);
    const b = await gw.refund(req);
    expect(a).toEqual(b);
    expect((await gw.refund({ ...req, idempotencyKey: 'k2' })).success).toBe(false);
  });

  it('PayPal stub refunds a capture at most up to the captured amount', async () => {
    const pp = new StubPayPalClient();
    const order = await pp.createOrder(
      { intent: 'CAPTURE', purchase_units: [{ reference_id: '1', amount: { currency_code: 'RUB', value: '10.00' } }] },
      'r1',
    );
    pp.approve(order.id);
    const cap = await pp.captureOrder(order.id, 'r2');
    const captureId = cap.purchase_units[0].payments.captures[0].id;
    const refund = await pp.refundCapture(captureId, { amount: { currency_code: 'RUB', value: '10.00' } }, 'r3');
    expect(refund.status).toBe('COMPLETED');
    await expect(pp.refundCapture(captureId, { amount: { currency_code: 'RUB', value: '10.00' } }, 'r4')).rejects.toMatchObject({
      issue: 'CAPTURE_FULLY_REFUNDED',
    });
  });
});
