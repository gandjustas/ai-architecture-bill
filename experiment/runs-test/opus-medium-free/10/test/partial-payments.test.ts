import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DECLINED_TEST_CARD, StubPaymentGateway } from '../src/payment';
import { PayPalApiError, StubPayPalClient } from '../src/paypal';
import { bearer, createProduct, loginAdmin, loginAs, PUBLIC_BASE_URL, registerCustomer, setupTestApp, stockOf, VALID_CARD, ADDRESS } from './helpers';

const cardGateway = new StubPaymentGateway();
const paypal = new StubPayPalClient(PUBLIC_BASE_URL);
const ctx = setupTestApp({ paymentGateway: cardGateway, paypalClient: paypal });

afterEach(() => {
  vi.restoreAllMocks();
});

/** A pending order for 3 × 100 ₽ = 300 ₽. */
async function order300() {
  const admin = await loginAdmin(ctx);
  const product = await createProduct(ctx, admin.token, { priceKopecks: 100_00, stock: 10 });
  const buyer = await registerCustomer(ctx);
  await request(ctx.app).post('/cart/items').set(bearer(buyer.token)).send({ productId: product.id, quantity: 3 });
  const order = (await request(ctx.app).post('/orders').set(bearer(buyer.token)).send({ shippingAddress: ADDRESS })).body.order;
  expect(order.totalKopecks).toBe(300_00);
  return { admin, product, buyer, orderId: order.id as number };
}

const payCard = (orderId: number, token: string, amountKopecks?: number, card: object = VALID_CARD) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ ...card, amountKopecks });

const startPayPal = (orderId: number, token: string, amountKopecks?: number) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'paypal', amountKopecks });

const approve = (approveUrl: string) => request(ctx.app).get(approveUrl.replace(PUBLIC_BASE_URL, ''));

const capture = (orderId: number, token: string, paypalOrderId: string) =>
  request(ctx.app).post(`/orders/${orderId}/pay/paypal/capture`).set(bearer(token)).send({ paypalOrderId });

async function payPayPal(orderId: number, token: string, amountKopecks?: number) {
  const start = await startPayPal(orderId, token, amountKopecks);
  expect(start.status).toBe(202);
  await approve(start.body.payment.approveUrl);
  return capture(orderId, token, start.body.payment.paypalOrderId);
}

const getOrder = async (orderId: number, token: string) =>
  (await request(ctx.app).get(`/orders/${orderId}`).set(bearer(token))).body.order;

const cancel = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/cancel`).set(bearer(token)).send({ reason: 'Передумал' });

describe('paying in parts', () => {
  it('order stays pending until successful payments cover the total, then becomes paid', async () => {
    const { buyer, orderId } = await order300();

    const p1 = await payCard(orderId, buyer.token, 100_00);
    expect(p1.status).toBe(200);
    expect(p1.body.order).toMatchObject({ status: 'pending', paidKopecks: 100_00, remainingKopecks: 200_00, paidAt: null });

    const p2 = await payCard(orderId, buyer.token, 50_00);
    expect(p2.body.order).toMatchObject({ status: 'pending', paidKopecks: 150_00, remainingKopecks: 150_00 });

    const p3 = await payCard(orderId, buyer.token, 150_00);
    expect(p3.body.order).toMatchObject({ status: 'paid', paidKopecks: 300_00, remainingKopecks: 0, paymentMethod: 'card' });
    expect(p3.body.order.paidAt).not.toBeNull();

    const { rows } = await ctx.pool.query(
      "SELECT amount_kopecks FROM payments WHERE order_id = $1 AND status = 'succeeded' ORDER BY id",
      [orderId],
    );
    expect(rows.map((r) => r.amount_kopecks)).toEqual([100_00, 50_00, 150_00]);
  });

  it('without an amount a payment covers the remaining balance', async () => {
    const { buyer, orderId } = await order300();
    await payCard(orderId, buyer.token, 120_00);
    const spy = vi.spyOn(cardGateway, 'charge');
    const res = await payCard(orderId, buyer.token);
    expect(res.body.order.status).toBe('paid');
    expect(spy.mock.calls[0][0].amountKopecks).toBe(180_00);
  });

  it('different methods can be combined: card + PayPal → paymentMethod "mixed"', async () => {
    const { buyer, orderId } = await order300();
    expect((await payCard(orderId, buyer.token, 100_00)).status).toBe(200);
    const create = vi.spyOn(paypal, 'createOrder');
    const res = await payPayPal(orderId, buyer.token);
    expect(res.status).toBe(200);
    expect(create.mock.calls[0][0].purchase_units[0].amount.value).toBe('200.00');
    expect(res.body.order).toMatchObject({ status: 'paid', paidKopecks: 300_00, paymentMethod: 'mixed' });

    const support = await loginAs(ctx, 'support');
    const payments = (await request(ctx.app).get(`/orders/${orderId}/payments`).set(bearer(support.token))).body.payments;
    expect(payments.map((p: { method: string; amountKopecks: number }) => [p.method, p.amountKopecks]).sort()).toEqual([
      ['card', 100_00],
      ['paypal', 200_00],
    ]);
  });

  it('several PayPal payments are possible', async () => {
    const { buyer, orderId } = await order300();
    expect((await payPayPal(orderId, buyer.token, 100_00)).body.order.status).toBe('pending');
    expect((await payPayPal(orderId, buyer.token, 200_00)).body.order).toMatchObject({ status: 'paid', paymentMethod: 'paypal' });
  });

  it('declined payments do not count', async () => {
    const { buyer, orderId } = await order300();
    const res = await payCard(orderId, buyer.token, 100_00, { ...VALID_CARD, cardNumber: DECLINED_TEST_CARD });
    expect(res.status).toBe(402);
    expect((await getOrder(orderId, buyer.token)).paidKopecks).toBe(0);
  });

  it('validates the amount', async () => {
    const { buyer, orderId } = await order300();
    for (const amountKopecks of [0, -100, 10.5, '100']) {
      expect((await payCard(orderId, buyer.token, amountKopecks as number)).status).toBe(400);
    }
    // A small part is fine: the 100 ₽ minimum applies to the order total, not to each part.
    expect((await payCard(orderId, buyer.token, 1)).status).toBe(200);
  });

  it('the minimum amount rule still applies to the order total', async () => {
    const admin = await loginAdmin(ctx);
    const p = await createProduct(ctx, admin.token, { priceKopecks: 50_00, stock: 5 });
    const buyer = await registerCustomer(ctx);
    await request(ctx.app).post('/cart/items').set(bearer(buyer.token)).send({ productId: p.id, quantity: 1 });
    const order = (await request(ctx.app).post('/orders').set(bearer(buyer.token)).send({ shippingAddress: ADDRESS })).body.order;
    expect((await payCard(order.id, buyer.token, 10_00)).status).toBe(422);
  });
});

describe('overpayment is refused', () => {
  it('a payment above the remaining balance is rejected without charging', async () => {
    const { buyer, orderId } = await order300();
    await payCard(orderId, buyer.token, 100_00);
    const spy = vi.spyOn(cardGateway, 'charge');
    const res = await payCard(orderId, buyer.token, 200_01);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('overpayment');
    expect(spy).not.toHaveBeenCalled();
    expect((await startPayPal(orderId, buyer.token, 250_00)).body.error.code).toBe('overpayment');
    expect((await getOrder(orderId, buyer.token)).paidKopecks).toBe(100_00);
  });

  it('a paid order accepts no further payments', async () => {
    const { buyer, orderId } = await order300();
    await payCard(orderId, buyer.token);
    expect((await payCard(orderId, buyer.token, 1)).status).toBe(409);
  });

  it('a PayPal checkout that would overpay at capture time is abandoned without capturing', async () => {
    const { buyer, orderId } = await order300();
    const start = await startPayPal(orderId, buyer.token, 200_00);
    await approve(start.body.payment.approveUrl);
    // Meanwhile the buyer pays 150 ₽ by card: only 150 ₽ remain, the PayPal checkout is for 200 ₽.
    expect((await payCard(orderId, buyer.token, 150_00)).status).toBe(200);

    const captureSpy = vi.spyOn(paypal, 'captureOrder');
    const res = await capture(orderId, buyer.token, start.body.payment.paypalOrderId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('overpayment');
    expect(captureSpy).not.toHaveBeenCalled();
    const { rows } = await ctx.pool.query("SELECT status FROM payments WHERE method = 'paypal'");
    expect(rows[0].status).toBe('cancelled');
    expect(await getOrder(orderId, buyer.token)).toMatchObject({ status: 'pending', paidKopecks: 150_00 });
  });

  it('a pending PayPal checkout is abandoned once the order is fully paid otherwise', async () => {
    const { buyer, orderId } = await order300();
    const start = await startPayPal(orderId, buyer.token, 100_00);
    await payCard(orderId, buyer.token);
    await approve(start.body.payment.approveUrl);
    expect((await capture(orderId, buyer.token, start.body.payment.paypalOrderId)).status).toBe(409);
    expect((await getOrder(orderId, buyer.token)).paidKopecks).toBe(300_00);
  });

  it('concurrent partial payments never exceed the total', async () => {
    const { buyer, orderId } = await order300();
    const results = await Promise.all([1, 2, 3, 4].map(() => payCard(orderId, buyer.token, 100_00)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);
    expect(await getOrder(orderId, buyer.token)).toMatchObject({ status: 'paid', paidKopecks: 300_00 });
  });
});

describe('cancellation refunds every successful payment', () => {
  it('fully paid by card + PayPal: each payment is refunded through its own provider', async () => {
    const { buyer, product, orderId } = await order300();
    await payCard(orderId, buyer.token, 120_00);
    await payPayPal(orderId, buyer.token);
    const cardSpy = vi.spyOn(cardGateway, 'refund');
    const paypalSpy = vi.spyOn(paypal, 'refundCapture');

    const res = await cancel(orderId, buyer.token);
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: 'cancelled', paidKopecks: 0 });
    expect(res.body.refunds).toEqual([
      expect.objectContaining({ method: 'card', amountKopecks: 120_00 }),
      expect.objectContaining({ method: 'paypal', amountKopecks: 180_00 }),
    ]);
    expect(cardSpy).toHaveBeenCalledTimes(1);
    expect(cardSpy.mock.calls[0][0].amountKopecks).toBe(120_00);
    expect(paypalSpy).toHaveBeenCalledTimes(1);
    expect(paypalSpy.mock.calls[0][1].amount.value).toBe('180.00');
    expect(await stockOf(ctx, product.id)).toBe(10);

    const n = ctx.notifier.sent[0];
    expect(n.data).toMatchObject({ refundedKopecks: 300_00 });
    expect(n.body).toContain('300.00 ₽');
    expect(n.body).toContain('120.00 ₽ на карту');
    expect(n.body).toContain('180.00 ₽ через PayPal');
  });

  it('partially paid (still pending) order: the parts paid so far are refunded', async () => {
    const { buyer, orderId } = await order300();
    await payCard(orderId, buyer.token, 50_00);
    await payCard(orderId, buyer.token, 70_00);
    const res = await cancel(orderId, buyer.token);
    expect(res.status).toBe(200);
    expect(res.body.refunds.map((r: { amountKopecks: number }) => r.amountKopecks)).toEqual([50_00, 70_00]);
    expect(res.body.order.refundedAt).not.toBeNull();
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM payments WHERE status = 'refunded'");
    expect(rows[0].n).toBe(2);
  });

  it('declined payments are not refunded', async () => {
    const { buyer, orderId } = await order300();
    await payCard(orderId, buyer.token, 100_00, { ...VALID_CARD, cardNumber: DECLINED_TEST_CARD });
    await payCard(orderId, buyer.token, 100_00);
    const res = await cancel(orderId, buyer.token);
    expect(res.body.refunds).toHaveLength(1);
  });

  it('if one refund fails: refunds made stay, order is not cancelled and no longer paid; retry refunds the rest', async () => {
    const { buyer, product, orderId } = await order300();
    await payCard(orderId, buyer.token, 100_00);
    await payPayPal(orderId, buyer.token);
    expect((await getOrder(orderId, buyer.token)).status).toBe('paid');

    vi.spyOn(paypal, 'refundCapture').mockRejectedValueOnce(
      new PayPalApiError(503, 'SERVICE_UNAVAILABLE', [{ issue: 'INTERNAL_SERVICE_ERROR' }]),
    );
    const cardSpy = vi.spyOn(cardGateway, 'refund');

    const failed = await cancel(orderId, buyer.token);
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe('refund_failed');
    expect(failed.body.error.message).toContain('1 of 2 payments refunded');
    // The card part was really refunded, so the order is no longer covered → back to pending.
    expect(await getOrder(orderId, buyer.token)).toMatchObject({ status: 'pending', paidKopecks: 200_00, remainingKopecks: 100_00 });
    expect(await stockOf(ctx, product.id)).toBe(7);
    expect(ctx.notifier.sent).toHaveLength(0);

    const retry = await cancel(orderId, buyer.token);
    expect(retry.status).toBe(200);
    expect(retry.body.refunds).toEqual([expect.objectContaining({ method: 'paypal', amountKopecks: 200_00 })]);
    expect(cardSpy).toHaveBeenCalledTimes(1); // the card payment was not refunded twice
    expect(await stockOf(ctx, product.id)).toBe(10);
    const { rows } = await ctx.pool.query(
      "SELECT method, status FROM refunds WHERE order_id = $1 ORDER BY id",
      [orderId],
    );
    expect(rows).toEqual([
      { method: 'card', status: 'succeeded' },
      { method: 'paypal', status: 'failed' },
      { method: 'paypal', status: 'succeeded' },
    ]);
  });

  it('a fully paid order can be delivered; partially paid cannot', async () => {
    const { admin, buyer, orderId } = await order300();
    await payCard(orderId, buyer.token, 100_00);
    expect((await request(ctx.app).post(`/orders/${orderId}/deliver`).set(bearer(admin.token))).status).toBe(409);
    await payCard(orderId, buyer.token);
    expect((await request(ctx.app).post(`/orders/${orderId}/deliver`).set(bearer(admin.token))).status).toBe(200);
  });
});
