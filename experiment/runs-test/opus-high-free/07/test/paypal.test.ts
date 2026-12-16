import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PAYPAL_DECLINING_PAYER, PayPalClient, StubPayPalClient } from '../src/payment/paypal';
import { minorToDecimal } from '../src/money';
import {
  TestContext,
  bearer,
  card,
  pendingOrder as placePendingOrder,
  registerCustomer,
  resetData,
  setupTestContext,
  stockOf,
} from './helpers';

/** Wraps the PayPal stub so tests can make the next capture fail or return a wrong amount. */
class FaultyPayPal implements PayPalClient {
  failNextCapture = false;
  tamperAmount = false;
  constructor(private readonly inner: StubPayPalClient) {}
  createOrder: PayPalClient['createOrder'] = (req, id) => this.inner.createOrder(req, id);
  refundCapture: PayPalClient['refundCapture'] = (id, body, rid) => this.inner.refundCapture(id, body, rid);
  voidOrder: PayPalClient['voidOrder'] = (id) => this.inner.voidOrder(id);
  captureOrder: PayPalClient['captureOrder'] = async (orderId, requestId) => {
    if (this.failNextCapture) {
      this.failNextCapture = false;
      throw new Error('socket hang up');
    }
    const cap = await this.inner.captureOrder(orderId, requestId);
    return this.tamperAmount ? { ...cap, amount: { ...cap.amount, value: '0.01' } } : cap;
  };
}

const REASON = 'Changed my mind';

let ctx: TestContext;
let faulty: FaultyPayPal;

beforeAll(async () => {
  ctx = await setupTestContext({ wrapPayPal: (stub) => (faulty = new FaultyPayPal(stub)) });
});

afterAll(async () => {
  await ctx.pool.end();
});

beforeEach(async () => {
  await resetData(ctx.pool);
  faulty.failNextCapture = false;
  faulty.tamperAmount = false;
});

const pendingOrder = (price?: number, qty?: number) => placePendingOrder(ctx, price, qty);

const startPayPal = (orderId: number, token: string, extra: object = {}) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'paypal', ...extra });

const capture = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/paypal/capture`).set(bearer(token));

describe('PayPal payment', () => {
  it('creates a PayPal checkout the buyer has to approve; the order stays pending', async () => {
    const { customer, order } = await pendingOrder(19999, 2);
    const res = await startPayPal(order.id, customer.token, { returnUrl: 'https://shop.example/return' }).expect(201);

    expect(res.body.order.status).toBe('pending');
    expect(res.body.payment).toMatchObject({ method: 'paypal', status: 'pending', amountMinor: 39998, cardLast4: null });
    expect(res.body.payment.providerOrderId).toBeTruthy();
    expect(res.body.action.type).toBe('redirect');
    expect(res.body.action.url).toContain(`token=${res.body.payment.providerOrderId}`);

    // PayPal received the amount in its own format: a decimal string in roubles.
    const ppOrder = ctx.paypal.getStubOrder(res.body.payment.providerOrderId)!;
    expect(ppOrder.amount).toEqual({ currency_code: 'RUB', value: '399.98' });
    expect(ppOrder.referenceId).toBe(`order-${order.id}`);
  });

  it('captures the payment after approval and marks the order paid', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token).expect(201);
    ctx.paypal.approve(start.body.payment.providerOrderId, 'alice@paypal.test');

    const res = await capture(order.id, customer.token).expect(200);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.payment).toMatchObject({
      method: 'paypal',
      status: 'succeeded',
      payerEmail: 'alice@paypal.test',
      amountMinor: 39998,
      approveUrl: null,
    });
    expect(res.body.payment.transactionId).toMatch(/^CAP-/);

    const again = await capture(order.id, customer.token).expect(409);
    expect(again.body.error.code).toBe('order_already_paid');
    await startPayPal(order.id, customer.token).expect(409);
  });

  it('refuses to capture before the buyer approved', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token).expect(201);
    const res = await capture(order.id, customer.token).expect(409);
    expect(res.body.error.code).toBe('payment_not_approved');
    expect(res.body.error.details.approveUrl).toBe(start.body.action.url);

    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200);
    expect(after.body.order.status).toBe('pending');
    expect(after.body.order.payments[0].status).toBe('pending');
  });

  it('returns the same checkout when PayPal is chosen again', async () => {
    const { customer, order } = await pendingOrder();
    const first = await startPayPal(order.id, customer.token).expect(201);
    const second = await startPayPal(order.id, customer.token).expect(200);
    expect(second.body.payment.id).toBe(first.body.payment.id);
    expect(second.body.payment.providerOrderId).toBe(first.body.payment.providerOrderId);
  });

  it('capture without a PayPal checkout is rejected', async () => {
    const { customer, order } = await pendingOrder();
    const res = await capture(order.id, customer.token).expect(409);
    expect(res.body.error.code).toBe('no_pending_paypal_payment');
  });

  it('a declined PayPal payment leaves the order pending; the buyer can retry or switch to card', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token).expect(201);
    ctx.paypal.approve(start.body.payment.providerOrderId, PAYPAL_DECLINING_PAYER);

    const res = await capture(order.id, customer.token).expect(402);
    expect(res.body.error).toMatchObject({ code: 'payment_declined', details: { reason: 'instrument_declined' } });
    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200);
    expect(after.body.order.status).toBe('pending');
    expect(after.body.order.payments.map((p: { status: string }) => p.status)).toEqual(['declined']);

    // A new PayPal checkout is created for the retry.
    const retry = await startPayPal(order.id, customer.token).expect(201);
    expect(retry.body.payment.providerOrderId).not.toBe(start.body.payment.providerOrderId);

    // ...or the buyer switches to card.
    await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(customer.token))
      .send({ method: 'card', card: card() })
      .expect(200);
  });

  it('paying by card voids an unfinished PayPal checkout so it cannot be captured', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token).expect(201);
    const ppId = start.body.payment.providerOrderId;

    await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(customer.token))
      .send({ method: 'card', card: card() })
      .expect(200);

    expect(ctx.paypal.getStubOrder(ppId)!.status).toBe('VOIDED');
    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200);
    expect(after.body.order.payments.map((p: { method: string; status: string }) => `${p.method}:${p.status}`)).toEqual([
      'paypal:voided',
      'card:succeeded',
    ]);
    await capture(order.id, customer.token).expect(409);
  });

  it('cancelling the order voids the PayPal checkout and returns stock', async () => {
    const { customer, order, product } = await pendingOrder(5000, 3);
    const start = await startPayPal(order.id, customer.token).expect(201);
    const ppId = start.body.payment.providerOrderId;
    expect(await stockOf(ctx.app, product.id)).toBe(7);

    await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: REASON }).expect(200);
    expect(await stockOf(ctx.app, product.id)).toBe(10);
    expect(ctx.paypal.getStubOrder(ppId)!.status).toBe('VOIDED');

    const res = await capture(order.id, customer.token).expect(409);
    expect(res.body.error.code).toBe('order_cancelled');
  });

  it('captures only once under concurrent capture requests', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token).expect(201);
    ctx.paypal.approve(start.body.payment.providerOrderId);

    const results = await Promise.all([1, 2, 3].map(() => capture(order.id, customer.token)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const { rows } = await ctx.pool.query(
      `SELECT count(*)::int AS n FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
      [order.id],
    );
    expect(rows[0].n).toBe(1);
  });

  it('a PayPal outage during capture keeps the payment pending and can be retried', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token).expect(201);
    ctx.paypal.approve(start.body.payment.providerOrderId);

    faulty.failNextCapture = true;
    await capture(order.id, customer.token).expect(502);
    let after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200);
    expect(after.body.order.status).toBe('pending');
    expect(after.body.order.payments[0].status).toBe('pending');

    await capture(order.id, customer.token).expect(200);
    after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200);
    expect(after.body.order.status).toBe('paid');
  });

  it('does not mark the order paid if PayPal captured a different amount', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token).expect(201);
    ctx.paypal.approve(start.body.payment.providerOrderId);
    faulty.tamperAmount = true;
    const res = await capture(order.id, customer.token).expect(502);
    expect(res.body.error.code).toBe('payment_provider_error');
    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200);
    expect(after.body.order.status).toBe('pending');
  });

  it("other customers cannot start or capture someone else's PayPal payment", async () => {
    const { customer, order } = await pendingOrder();
    await startPayPal(order.id, customer.token).expect(201);
    const stranger = await registerCustomer(ctx.app);
    await startPayPal(order.id, stranger.token).expect(404);
    await capture(order.id, stranger.token).expect(404);
  });

  it('validates the payment method and URLs', async () => {
    const { customer, order } = await pendingOrder();
    const pay = (body: object) => request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(customer.token)).send(body);
    expect((await pay({ method: 'bitcoin' })).status).toBe(400);
    expect((await pay({})).status).toBe(400);
    expect((await pay({ method: 'paypal', returnUrl: 'javascript:alert(1)' })).status).toBe(400);
    expect((await pay({ method: 'card' })).status).toBe(400);
  });

  it('the sandbox approve link plays the buyer approving on PayPal', async () => {
    const { customer, order } = await pendingOrder();
    const start = await startPayPal(order.id, customer.token).expect(201);
    const url = new URL(start.body.action.url);
    await request(ctx.app).get(`${url.pathname}${url.search}`).expect(200);
    await capture(order.id, customer.token).expect(200);
  });
});

describe('minorToDecimal', () => {
  it('formats minor units as a PayPal decimal amount', () => {
    expect(minorToDecimal(0, 'RUB')).toBe('0.00');
    expect(minorToDecimal(5, 'RUB')).toBe('0.05');
    expect(minorToDecimal(3998, 'RUB')).toBe('39.98');
    expect(minorToDecimal(100000, 'RUB')).toBe('1000.00');
  });
});
