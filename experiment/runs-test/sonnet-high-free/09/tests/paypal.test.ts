import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PayPalClient } from '../src/gateway.js';
import { kopecksToDecimal } from '../src/gateway.js';
import {
  GOOD_CARD,
  addToCart,
  bearer,
  checkout,
  newAdmin,
  newCustomer,
  newProduct,
  reset,
  setup,
  stockOf,
} from './helpers.js';
import type { Ctx } from './helpers.js';

let ctx: Ctx;
let admin: Awaited<ReturnType<typeof newAdmin>>;
let alice: Awaited<ReturnType<typeof newCustomer>>;
let calls: string[];
let outage = false;

// Records the call sequence so the two-step PayPal flow can be asserted.
const paypal: PayPalClient = {
  async createOrder(req) {
    calls.push(`create:${req.referenceId}:${req.amount.currencyCode}:${req.amount.value}`);
    if (outage) throw new Error('paypal down');
    return { id: 'PP-1', status: 'CREATED' };
  },
  async captureOrder(id, payer) {
    calls.push(`capture:${id}:${payer.email}`);
    if (payer.email === 'declined@paypal.test') {
      return { id: 'CAP-1', status: 'DECLINED', statusDetails: 'INSTRUMENT_DECLINED' };
    }
    return { id: 'CAP-1', status: 'COMPLETED' };
  },
  async refundCapture(captureId, req) {
    calls.push(`refund:${captureId}:${req.amount.currencyCode}:${req.amount.value}`);
    return { id: 'REF-1', status: 'COMPLETED' };
  },
};

beforeAll(async () => {
  ctx = await setup(undefined, paypal);
});
afterAll(() => ctx.pool.end());
beforeEach(async () => {
  await reset(ctx.pool);
  calls = [];
  outage = false;
  admin = await newAdmin(ctx);
  alice = await newCustomer(ctx);
});

const payPal = (token: string, orderId: number, email = 'buyer@example.com') =>
  ctx.api.post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'paypal', paypal: { email } });

async function pendingOrder(priceKopecks = 123456, qty = 1) {
  const p = await newProduct(ctx, admin.token, priceKopecks, 10);
  await addToCart(ctx, alice.token, p.id, qty);
  const res = await checkout(ctx, alice.token);
  return { product: p, order: res.body.order as { id: number } };
}

describe('PayPal payment', () => {
  it('converts kopecks to a decimal string exactly', () => {
    expect(kopecksToDecimal(0)).toBe('0.00');
    expect(kopecksToDecimal(5)).toBe('0.05');
    expect(kopecksToDecimal(19990)).toBe('199.90');
    expect(kopecksToDecimal(123456)).toBe('1234.56');
  });

  it('pays an order through PayPal (create order, then capture)', async () => {
    const { order } = await pendingOrder(123456, 2);
    const res = await payPal(alice.token, order.id, 'Buyer@Example.com');
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.order.payments).toHaveLength(1);
    expect(res.body.order.payments[0]).toMatchObject({
      method: 'paypal',
      amountKopecks: 246912,
      cardLast4: null,
      payerEmail: 'buyer@example.com',
      status: 'succeeded',
    });
    expect(calls).toEqual([
      `create:order-${order.id}:RUB:2469.12`,
      'capture:PP-1:buyer@example.com',
    ]);
  });

  it('a declined PayPal payment gives 402 and keeps the order pending', async () => {
    const { order, product } = await pendingOrder();
    const res = await payPal(alice.token, order.id, 'declined@paypal.test');
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe('payment_declined');
    expect(res.body.error.reason).toBe('instrument_declined');
    const o = await ctx.api.get(`/orders/${order.id}`).set(bearer(alice.token));
    expect(o.body.order.status).toBe('pending');
    expect(o.body.order.payments[0]).toMatchObject({ method: 'paypal', status: 'declined' });
    expect(await stockOf(ctx, product.id)).toBe(9);
    // the buyer can retry with a different method
    const retry = await ctx.api
      .post(`/orders/${order.id}/pay`)
      .set(bearer(alice.token))
      .send({ method: 'card', card: GOOD_CARD });
    expect(retry.status).toBe(200);
    expect(retry.body.order.payments.map((p: { method: string }) => p.method)).toEqual(['paypal', 'card']);
  });

  it('works with the built-in stub client', async () => {
    const stubbed = await setup();
    try {
      const p = await newProduct(stubbed, admin.token, 10000, 5);
      await addToCart(stubbed, alice.token, p.id, 1);
      const order = (await checkout(stubbed, alice.token)).body.order;
      const bad = await stubbed.api
        .post(`/orders/${order.id}/pay`)
        .set(bearer(alice.token))
        .send({ method: 'paypal', paypal: { email: 'nofunds@paypal.test' } });
      expect(bad.status).toBe(402);
      expect(bad.body.error.reason).toBe('payer_cannot_pay');
      const ok = await stubbed.api
        .post(`/orders/${order.id}/pay`)
        .set(bearer(alice.token))
        .send({ method: 'paypal', paypal: { email: 'someone@example.com' } });
      expect(ok.status).toBe(200);
    } finally {
      await stubbed.pool.end();
    }
  });

  it('paying twice is impossible across methods and concurrently', async () => {
    const { order } = await pendingOrder();
    const results = await Promise.all([
      payPal(alice.token, order.id),
      ctx.api.post(`/orders/${order.id}/pay`).set(bearer(alice.token)).send({ method: 'card', card: GOOD_CARD }),
      payPal(alice.token, order.id),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    const { rows } = await ctx.pool.query(`SELECT count(*)::int AS n FROM payments WHERE status = 'succeeded'`);
    expect(rows[0].n).toBe(1);
  });

  it('only the owner pays; other customers and admin get 404, nothing is called', async () => {
    const { order } = await pendingOrder();
    const bob = await newCustomer(ctx);
    expect((await payPal(bob.token, order.id)).status).toBe(404);
    expect((await payPal(admin.token, order.id)).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it('cannot pay a cancelled order via PayPal', async () => {
    const { order } = await pendingOrder();
    await ctx.api.post(`/orders/${order.id}/cancel`).set(bearer(alice.token)).send({ reason: 'changed my mind' });
    expect((await payPal(alice.token, order.id)).status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it('cancelling a paid PayPal order refunds the PayPal capture, not a card', async () => {
    const { order, product } = await pendingOrder(123456, 2);
    await payPal(alice.token, order.id);
    calls = [];
    const res = await ctx.api.post(`/orders/${order.id}/cancel`).set(bearer(alice.token)).send({ reason: 'changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.order.refunds).toHaveLength(1);
    expect(res.body.order.refunds[0]).toMatchObject({ method: 'paypal', amountKopecks: 246912, status: 'succeeded' });
    expect(calls).toEqual(['refund:CAP-1:RUB:2469.12']);
    expect(await stockOf(ctx, product.id)).toBe(10);
  });

  it('PayPal outage yields 502 and the order stays pending', async () => {
    const { order } = await pendingOrder();
    outage = true;
    expect((await payPal(alice.token, order.id)).status).toBe(502);
    const o = await ctx.api.get(`/orders/${order.id}`).set(bearer(alice.token));
    expect(o.body.order.status).toBe('pending');
    expect(o.body.order.payments).toHaveLength(0);
  });

  it.each([
    [{ method: 'paypal' }],
    [{ method: 'paypal', paypal: {} }],
    [{ method: 'paypal', paypal: { email: 'nope' } }],
    [{ method: 'paypal', card: GOOD_CARD }],
    [{ method: 'bitcoin' }],
    [{ method: 'card' }],
    [{}],
  ])('rejects invalid payment request %j with 400 and calls no provider', async (body) => {
    const { order } = await pendingOrder();
    const res = await ctx.api.post(`/orders/${order.id}/pay`).set(bearer(alice.token)).send(body);
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('the original card request shape (no "method") still works', async () => {
    const { order } = await pendingOrder();
    const res = await ctx.api.post(`/orders/${order.id}/pay`).set(bearer(alice.token)).send({ card: GOOD_CARD });
    expect(res.status).toBe(200);
    expect(res.body.order.payments[0]).toMatchObject({ method: 'card', cardLast4: '4242', payerEmail: null });
  });
});
