import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { kopecksToPayPalValue, payPalValueToKopecks, StubPayPalClient } from '../src/paypal';
import {
  bearer,
  createProduct,
  Ctx,
  loginAdmin,
  PUBLIC_BASE_URL,
  registerCustomer,
  setupTestApp,
  stockOf,
  VALID_CARD,
} from './helpers';

const ctx = setupTestApp();

async function pendingOrder(c: Ctx, priceKopecks = 12345, quantity = 2) {
  const admin = await loginAdmin(c);
  const product = await createProduct(c, admin.token, { priceKopecks, stock: 10 });
  const buyer = await registerCustomer(c);
  await request(c.app).post('/cart/items').set(bearer(buyer.token)).send({ productId: product.id, quantity });
  const order = (await request(c.app).post('/orders').set(bearer(buyer.token))).body.order;
  return { admin, product, buyer, order };
}

const startPayPal = (orderId: number, token: string, extra: object = {}) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'paypal', ...extra });

/** Simulates the buyer visiting PayPal's approval page (served by the stub). */
const buyerDecides = (approveUrl: string, decision: 'approve' | 'decline' | 'cancel') =>
  request(ctx.app).get(`${approveUrl.replace(PUBLIC_BASE_URL, '')}?decision=${decision}`);

const capture = (orderId: number, token: string, paypalOrderId: string) =>
  request(ctx.app).post(`/orders/${orderId}/pay/paypal/capture`).set(bearer(token)).send({ paypalOrderId });

describe('payment method selection', () => {
  it('requires the buyer to choose a supported method', async () => {
    const { buyer, order } = await pendingOrder(ctx);
    const { method: _m, ...cardOnly } = VALID_CARD;
    expect((await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send(cardOnly)).status).toBe(400);
    const res = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send({ method: 'bitcoin' });
    expect(res.status).toBe(400);
  });
});

describe('PayPal payment', () => {
  it('full flow: create PayPal order → buyer approves → capture → order paid', async () => {
    const { buyer, order, product } = await pendingOrder(ctx, 12345, 2);

    const start = await startPayPal(order.id, buyer.token, { returnUrl: 'https://shop.example/return' });
    expect(start.status).toBe(202);
    expect(start.body.payment).toMatchObject({ method: 'paypal', status: 'pending' });
    const { paypalOrderId, approveUrl } = start.body.payment;
    expect(approveUrl).toBe(`${PUBLIC_BASE_URL}/paypal-stub/checkout/${paypalOrderId}`);

    // PayPal received the amount as a decimal string, not kopecks.
    const stubOrder = (ctx.paypal as StubPayPalClient).getOrder(paypalOrderId)!;
    expect(stubOrder.request.purchase_units[0].amount).toEqual({ currency_code: 'RUB', value: '246.90' });

    // Order stays pending until capture.
    expect((await request(ctx.app).get(`/orders/${order.id}`).set(bearer(buyer.token))).body.order.status).toBe('pending');

    const approval = await buyerDecides(approveUrl, 'approve');
    expect(approval.status).toBe(303);
    expect(approval.headers.location).toBe(`https://shop.example/return?token=${paypalOrderId}`);

    const res = await capture(order.id, buyer.token, paypalOrderId);
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: 'paid', paymentMethod: 'paypal' });

    const { rows } = await ctx.pool.query('SELECT * FROM payments WHERE order_id = $1', [order.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ method: 'paypal', status: 'succeeded', amount_kopecks: 24690, provider_ref: paypalOrderId });
    expect(rows[0].transaction_id).toMatch(/^CAP-/);
    expect(rows[0].card_last4).toBeNull();
    expect(await stockOf(ctx, product.id)).toBe(8);
  });

  it('capture before buyer approval is rejected and the order stays payable', async () => {
    const { buyer, order } = await pendingOrder(ctx);
    const { paypalOrderId, approveUrl } = (await startPayPal(order.id, buyer.token)).body.payment;

    const early = await capture(order.id, buyer.token, paypalOrderId);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('paypal_not_approved');

    expect((await buyerDecides(approveUrl, 'approve')).status).toBe(200);
    expect((await capture(order.id, buyer.token, paypalOrderId)).body.order.status).toBe('paid');
  });

  it('repeated start returns the same pending PayPal checkout', async () => {
    const { buyer, order } = await pendingOrder(ctx);
    const a = (await startPayPal(order.id, buyer.token)).body.payment;
    const b = (await startPayPal(order.id, buyer.token)).body.payment;
    expect(b.paypalOrderId).toBe(a.paypalOrderId);
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM payments WHERE method = 'paypal'");
    expect(rows[0].n).toBe(1);
  });

  it('declined funding: payment declined, order still pending, buyer can pay by card instead', async () => {
    const { buyer, order } = await pendingOrder(ctx);
    const { paypalOrderId, approveUrl } = (await startPayPal(order.id, buyer.token)).body.payment;
    await buyerDecides(approveUrl, 'decline');

    const res = await capture(order.id, buyer.token, paypalOrderId);
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe('payment_declined');
    expect((await request(ctx.app).get(`/orders/${order.id}`).set(bearer(buyer.token))).body.order.status).toBe('pending');

    const card = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send(VALID_CARD);
    expect(card.status).toBe(200);
    expect(card.body.order).toMatchObject({ status: 'paid', paymentMethod: 'card' });
  });

  it('paying by card abandons an unfinished PayPal checkout, which can no longer be captured', async () => {
    const { buyer, order } = await pendingOrder(ctx);
    const { paypalOrderId, approveUrl } = (await startPayPal(order.id, buyer.token)).body.payment;
    await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send(VALID_CARD);
    await buyerDecides(approveUrl, 'approve');

    const res = await capture(order.id, buyer.token, paypalOrderId);
    expect(res.status).toBe(409);
    const { rows } = await ctx.pool.query("SELECT status FROM payments WHERE method = 'paypal'");
    expect(rows[0].status).toBe('cancelled');
  });

  it('cancelling the order abandons the PayPal checkout and returns stock', async () => {
    const { buyer, order, product } = await pendingOrder(ctx, 100, 3);
    const { paypalOrderId, approveUrl } = (await startPayPal(order.id, buyer.token)).body.payment;
    expect((await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(buyer.token))).status).toBe(200);
    expect(await stockOf(ctx, product.id)).toBe(10);

    await buyerDecides(approveUrl, 'approve');
    const res = await capture(order.id, buyer.token, paypalOrderId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('invalid_status');
    // Funds were never captured at PayPal.
    expect((ctx.paypal as StubPayPalClient).getOrder(paypalOrderId)!.status).toBe('APPROVED');
  });

  it('a paid order cannot be paid again with PayPal and cannot be cancelled', async () => {
    const { buyer, order } = await pendingOrder(ctx);
    const { paypalOrderId, approveUrl } = (await startPayPal(order.id, buyer.token)).body.payment;
    await buyerDecides(approveUrl, 'approve');
    await capture(order.id, buyer.token, paypalOrderId);

    expect((await startPayPal(order.id, buyer.token)).status).toBe(409);
    expect((await capture(order.id, buyer.token, paypalOrderId)).status).toBe(409);
    expect((await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(buyer.token))).status).toBe(409);
  });

  it('concurrent captures pay the order exactly once', async () => {
    const { buyer, order } = await pendingOrder(ctx);
    const { paypalOrderId, approveUrl } = (await startPayPal(order.id, buyer.token)).body.payment;
    await buyerDecides(approveUrl, 'approve');
    const results = await Promise.all([1, 2, 3].map(() => capture(order.id, buyer.token, paypalOrderId)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
  });

  it('only the owner can start or capture a PayPal payment', async () => {
    const { admin, buyer, order } = await pendingOrder(ctx);
    const other = await registerCustomer(ctx);
    expect((await startPayPal(order.id, other.token)).status).toBe(404);
    expect((await startPayPal(order.id, admin.token)).status).toBe(403);
    const { paypalOrderId } = (await startPayPal(order.id, buyer.token)).body.payment;
    expect((await capture(order.id, other.token, paypalOrderId)).status).toBe(404);
  });

  it('rejects unknown PayPal order ids and invalid return URLs', async () => {
    const { buyer, order } = await pendingOrder(ctx);
    expect((await capture(order.id, buyer.token, 'NOPE')).status).toBe(404);
    expect((await startPayPal(order.id, buyer.token, { returnUrl: 'javascript:alert(1)' })).status).toBe(400);
  });

  it('customer and admin order lists show the payment method', async () => {
    const { admin, buyer, order } = await pendingOrder(ctx);
    const { paypalOrderId, approveUrl } = (await startPayPal(order.id, buyer.token)).body.payment;
    await buyerDecides(approveUrl, 'approve');
    await capture(order.id, buyer.token, paypalOrderId);
    const all = await request(ctx.app).get('/orders').set(bearer(admin.token));
    expect(all.body.orders[0]).toMatchObject({ id: order.id, paymentMethod: 'paypal' });
  });
});

describe('PayPal amount conversion', () => {
  it('converts kopecks to PayPal decimal strings and back', () => {
    expect(kopecksToPayPalValue(0)).toBe('0.00');
    expect(kopecksToPayPalValue(5)).toBe('0.05');
    expect(kopecksToPayPalValue(24690)).toBe('246.90');
    expect(payPalValueToKopecks('246.90')).toBe(24690);
    expect(payPalValueToKopecks('246.9')).toBe(24690);
    expect(payPalValueToKopecks('7')).toBe(700);
  });
});
