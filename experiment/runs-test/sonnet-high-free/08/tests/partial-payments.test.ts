import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PayPalClient, PaymentGateway } from '../src/gateway.js';
import type { Notification, Notifier } from '../src/notifications.js';
import { createUser } from '../src/users.js';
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
let product: { id: number };
let calls: string[];
let sent: Notification[];
let cardDeclines: boolean;
let paypalRefundMode: 'ok' | 'throw' | 'fail';

const card: PaymentGateway = {
  async charge(_c, amount) {
    calls.push(`card:${amount}`);
    if (cardDeclines) return { approved: false, reason: 'card_declined' };
    return { approved: true, reference: `card-${calls.length}` };
  },
  async refund(ref, amount, _o, _cur, reason) {
    calls.push(`card-refund:${ref}:${amount}:${reason}`);
    return { approved: true, reference: 'card-refund' };
  },
};
const paypal: PayPalClient = {
  async createOrder(req) {
    calls.push(`paypal:${req.amount.value}`);
    return { id: `PP-${calls.length}`, status: 'CREATED' };
  },
  async captureOrder(id) {
    return { id: `CAP-${id}`, status: 'COMPLETED' };
  },
  async refundCapture(id, req) {
    calls.push(`paypal-refund:${id}:${req.amount.value}`);
    if (paypalRefundMode === 'throw') throw new Error('paypal down');
    if (paypalRefundMode === 'fail') return { id: 'R', status: 'FAILED', statusDetails: 'DECLINED' };
    return { id: 'PP-REFUND', status: 'COMPLETED' };
  },
};
const notifier: Notifier = {
  async send(n) {
    sent.push(n);
  },
};

beforeAll(async () => {
  ctx = await setup(card, paypal, notifier);
});
afterAll(() => ctx.pool.end());
beforeEach(async () => {
  await reset(ctx.pool);
  calls = [];
  sent = [];
  cardDeclines = false;
  paypalRefundMode = 'ok';
  admin = await newAdmin(ctx);
  alice = await newCustomer(ctx);
  product = await newProduct(ctx, admin.token, 10000, 50);
});

/** An order of `qty` x 100.00 RUB (no discounts below 5000 RUB). */
async function order(qty = 3, body?: object) {
  await addToCart(ctx, alice.token, product.id, qty);
  const req = ctx.api.post('/orders').set(bearer(alice.token));
  const res = body ? await req.send(body) : await req;
  expect(res.status).toBe(201);
  return res.body.order as { id: number; totalKopecks: number };
}
const payCard = (id: number, amountKopecks?: number, token = alice.token) =>
  ctx.api
    .post(`/orders/${id}/pay`)
    .set(bearer(token))
    .send({ method: 'card', card: GOOD_CARD, ...(amountKopecks === undefined ? {} : { amountKopecks }) });
const payPal = (id: number, amountKopecks?: number) =>
  ctx.api
    .post(`/orders/${id}/pay`)
    .set(bearer(alice.token))
    .send({ method: 'paypal', paypal: { email: 'b@example.com' }, ...(amountKopecks === undefined ? {} : { amountKopecks }) });
const cancel = (id: number, token = alice.token, reason = 'changed my mind') =>
  ctx.api.post(`/orders/${id}/cancel`).set(bearer(token)).send({ reason });
const get = async (id: number) => (await ctx.api.get(`/orders/${id}`).set(bearer(alice.token))).body.order;

describe('paying in parts', () => {
  it('the order stays pending until the successful payments cover the total, then becomes paid', async () => {
    const o = await order(3); // 300.00 RUB
    const first = await payCard(o.id, 10000);
    expect(first.status).toBe(200);
    expect(first.body.order).toMatchObject({
      status: 'pending',
      paidKopecks: 10000,
      remainingKopecks: 20000,
      paidAt: null,
    });
    const second = await payPal(o.id, 20000);
    expect(second.status).toBe(200);
    expect(second.body.order).toMatchObject({
      status: 'paid',
      paidKopecks: 30000,
      remainingKopecks: 0,
      totalKopecks: 30000,
    });
    expect(second.body.order.paidAt).toBeTruthy();
    expect(second.body.order.payments.map((p: { method: string; amountKopecks: number }) => [p.method, p.amountKopecks]))
      .toEqual([['card', 10000], ['paypal', 20000]]);
    expect(calls).toEqual(['card:10000', 'paypal:200.00']);
  });

  it('without an amount the whole remaining amount is paid', async () => {
    const o = await order(3);
    await payCard(o.id, 12000);
    const rest = await payPal(o.id);
    expect(rest.body.order).toMatchObject({ status: 'paid', paidKopecks: 30000 });
    expect(calls).toEqual(['card:12000', 'paypal:180.00']);
    expect(rest.body.order.payments[1].amountKopecks).toBe(18000);
  });

  it('three or more payments, also by the same method', async () => {
    const o = await order(3);
    for (const amount of [5000, 5000, 5000, 5000, 10000]) {
      expect((await payCard(o.id, amount)).status).toBe(200);
    }
    expect((await get(o.id)).status).toBe('paid');
    expect((await get(o.id)).payments).toHaveLength(5);
  });

  it('overpayment is rejected: more than the remaining amount, no provider call, no record', async () => {
    const o = await order(3);
    const tooMuch = await payCard(o.id, 30001);
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error.code).toBe('overpayment');
    expect(tooMuch.body.error.details).toMatchObject({ remainingKopecks: 30000, requestedKopecks: 30001 });
    await payCard(o.id, 25000);
    const again = await payPal(o.id, 5001);
    expect(again.status).toBe(409);
    expect(again.body.error.details.remainingKopecks).toBe(5000);
    expect(calls).toEqual(['card:25000']);
    const state = await get(o.id);
    expect(state.payments).toHaveLength(1);
    expect(state.paidKopecks).toBe(25000);
    expect((await payPal(o.id, 5000)).status).toBe(200); // exactly the rest is fine
  });

  it('a fully paid order accepts no further payments', async () => {
    const o = await order(3);
    await payCard(o.id);
    const res = await payCard(o.id, 100);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('order_not_payable');
    expect((await get(o.id)).payments).toHaveLength(1);
  });

  it.each([[0], [-5], [1.5], ['100'], [null]])('an invalid amount %j is a 400', async (amount) => {
    const o = await order(3);
    const res = await ctx.api
      .post(`/orders/${o.id}/pay`)
      .set(bearer(alice.token))
      .send({ method: 'card', card: GOOD_CARD, amountKopecks: amount });
    expect(res.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it('a declined partial payment changes nothing about the remaining amount', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    cardDeclines = true;
    const declined = await payCard(o.id, 10000);
    expect(declined.status).toBe(402);
    expect(declined.body.order).toMatchObject({ status: 'pending', paidKopecks: 10000, remainingKopecks: 20000 });
    cardDeclines = false;
    expect((await payPal(o.id)).body.order.status).toBe('paid'); // pays the remaining 20000
    const state = await get(o.id);
    expect(state.payments.map((p: { status: string }) => p.status)).toEqual(['succeeded', 'declined', 'succeeded']);
    expect(state.paidKopecks).toBe(30000);
  });

  it('only successful payments count toward paid', async () => {
    const o = await order(3);
    cardDeclines = true;
    await payCard(o.id); // declined full payment
    expect((await get(o.id)).status).toBe('pending');
    expect((await get(o.id)).paidKopecks).toBe(0);
  });

  it('concurrent partial payments can never overpay', async () => {
    const o = await order(3); // 30000
    const results = await Promise.all([
      payCard(o.id, 20000),
      payPal(o.id, 20000),
      payCard(o.id, 20000),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    const state = await get(o.id);
    expect(state.paidKopecks).toBe(20000);
    expect(state.status).toBe('pending');
  });

  it('concurrent payments that exactly cover the total all succeed and close the order once', async () => {
    const o = await order(3);
    const results = await Promise.all([
      payCard(o.id, 10000),
      payPal(o.id, 10000),
      payCard(o.id, 10000),
      payCard(o.id, 10000),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);
    const state = await get(o.id);
    expect(state).toMatchObject({ status: 'paid', paidKopecks: 30000, remainingKopecks: 0 });
  });

  it('the minimum payable amount applies to the order, not to each part', async () => {
    const o = await order(1); // 100.00 RUB: exactly the minimum
    expect((await payCard(o.id, 1)).status).toBe(200); // a 1 kopeck part is fine
    expect((await payCard(o.id, 9999)).body.order.status).toBe('paid');

    await reset(ctx.pool);
    admin = await newAdmin(ctx);
    alice = await newCustomer(ctx);
    const small = await ctx.api.post('/products').set(bearer(admin.token)).send({ name: 'S', priceKopecks: 9000, stock: 5 });
    await addToCart(ctx, alice.token, small.body.product.id, 1);
    const so = (await checkout(ctx, alice.token)).body.order;
    const res = await payCard(so.id, 1000);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('amount_below_minimum');
  });

  it('parts add up to the discounted total', async () => {
    const o = await order(3, { promoCode: 'SALE20' }); // 300.00 - 20% = 240.00
    expect(o.totalKopecks).toBe(24000);
    expect((await payCard(o.id, 24001)).status).toBe(409);
    await payCard(o.id, 14000);
    const rest = await payPal(o.id);
    expect(rest.body.order).toMatchObject({ status: 'paid', paidKopecks: 24000 });
    expect(calls).toEqual(['card:14000', 'paypal:100.00']);
  });

  it('only the owner can pay a part', async () => {
    const o = await order(3);
    const bob = await newCustomer(ctx);
    expect((await payCard(o.id, 100, bob.token)).status).toBe(404);
    expect((await payCard(o.id, 100, admin.token)).status).toBe(404);
  });
});

describe('cancelling refunds every successful payment', () => {
  it('refunds each payment through its own provider and returns the stock', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    await payPal(o.id, 20000);
    calls = [];
    const res = await cancel(o.id, alice.token, 'wrong size');
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: 'cancelled', paidKopecks: 30000, refundedKopecks: 30000 });
    expect(res.body.order.refunds.map((r: { method: string; amountKopecks: number; status: string }) => [r.method, r.amountKopecks, r.status]))
      .toEqual([['card', 10000, 'succeeded'], ['paypal', 20000, 'succeeded']]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatch(/^card-refund:card-\d+:10000:wrong size$/);
    expect(calls[1]).toMatch(/^paypal-refund:CAP-PP-\d+:200\.00$/);
    expect(await stockOf(ctx, product.id)).toBe(50);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain('300.00 RUB');
    expect(sent[0]!.body).toContain('payment methods');
    expect(sent[0]!.body).toContain('wrong size');
  });

  it('a declined payment is not refunded (no money was taken)', async () => {
    const o = await order(3);
    cardDeclines = true;
    await payCard(o.id, 10000);
    cardDeclines = false;
    await payCard(o.id, 10000);
    calls = [];
    const res = await cancel(o.id);
    expect(res.body.order.refunds).toHaveLength(1);
    expect(res.body.order.refundedKopecks).toBe(10000);
  });

  it('a partially paid (still pending) order can be cancelled; what was paid is refunded', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    calls = [];
    const res = await cancel(o.id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.order.refundedKopecks).toBe(10000);
    expect(res.body.order.remainingKopecks).toBe(0);
    expect(calls).toHaveLength(1);
    expect(await stockOf(ctx, product.id)).toBe(50);
    expect(sent[0]!.body).toContain('100.00 RUB');
    // and it can no longer be paid
    expect((await payCard(o.id, 100)).status).toBe(409);
  });

  it('an order without payments is cancelled without refunds', async () => {
    const o = await order(3);
    const res = await cancel(o.id);
    expect(res.body.order.refunds).toHaveLength(0);
    expect(calls).toEqual([]);
    expect(sent[0]!.body).not.toContain('refunded');
  });

  it('repeated cancels refund only once', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    await payPal(o.id, 20000);
    calls = [];
    const results = await Promise.all([cancel(o.id), cancel(o.id, admin.token)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(calls).toHaveLength(2);
    expect(await stockOf(ctx, product.id)).toBe(50);
  });

  it('picking started blocks cancelling a partially paid order too', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    await ctx.api.post(`/orders/${o.id}/start-picking`).set(bearer(admin.token));
    const res = await cancel(o.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('order_picking_started');
    expect(calls).toEqual(['card:10000']);
  });

  it('support cannot cancel an order that has payments (that would be a refund)', async () => {
    const email = 'support@example.com';
    const support = await createUser(ctx.pool, email, 'password123', 'support');
    const login = await ctx.api.post('/auth/login').send({ email, password: 'password123' });
    const token = login.body.token as string;
    await addToCart(ctx, token, product.id, 3);
    const o = (await checkout(ctx, token)).body.order;
    await ctx.api.post(`/orders/${o.id}/pay`).set(bearer(token)).send({ method: 'card', card: GOOD_CARD, amountKopecks: 10000 });
    calls = [];
    const res = await ctx.api.post(`/orders/${o.id}/cancel`).set(bearer(token)).send({ reason: 'x' });
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
    expect(support.id).toBeGreaterThan(0);
  });
});

describe('a refund failing midway', () => {
  it('keeps the finished refunds, leaves the order uncancelled and resumes without repeating them', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    await payPal(o.id, 20000);
    calls = [];
    paypalRefundMode = 'throw';
    const failed = await cancel(o.id);
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe('refund_failed');
    let state = await get(o.id);
    expect(state.status).toBe('paid');
    expect(state.cancelReason).toBeNull();
    expect(state.refunds.map((r: { method: string; status: string }) => [r.method, r.status])).toEqual([['card', 'succeeded']]);
    expect(await stockOf(ctx, product.id)).toBe(47);
    expect(sent).toHaveLength(0);

    paypalRefundMode = 'ok';
    calls = [];
    const retry = await cancel(o.id);
    expect(retry.status).toBe(200);
    expect(calls).toHaveLength(1); // only the PayPal refund; the card was not refunded twice
    expect(calls[0]).toMatch(/^paypal-refund/);
    state = await get(o.id);
    expect(state.status).toBe('cancelled');
    expect(state.refundedKopecks).toBe(30000);
    expect(state.refunds.filter((r: { status: string }) => r.status === 'succeeded')).toHaveLength(2);
    expect(await stockOf(ctx, product.id)).toBe(50);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain('300.00 RUB');
  });

  it('a declined refund is recorded as failed, the order is not cancelled, retry works', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    await payPal(o.id, 20000);
    paypalRefundMode = 'fail';
    const failed = await cancel(o.id);
    expect(failed.status).toBe(502);
    const state = await get(o.id);
    expect(state.refunds.map((r: { status: string }) => r.status)).toEqual(['succeeded', 'failed']);
    expect(state.status).toBe('paid');
    paypalRefundMode = 'ok';
    expect((await cancel(o.id)).status).toBe(200);
  });

  it('once refunds have started, the order accepts no new payments, picking or delivery', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    await payPal(o.id, 10000); // 10000 still remaining, order pending
    paypalRefundMode = 'throw';
    expect((await cancel(o.id)).status).toBe(502);
    const pay = await payCard(o.id, 10000);
    expect(pay.status).toBe(409);
    expect(pay.body.error.code).toBe('cancellation_in_progress');
    const pick = await ctx.api.post(`/orders/${o.id}/start-picking`).set(bearer(admin.token));
    expect(pick.status).toBe(409);
    expect(pick.body.error.code).toBe('cancellation_in_progress');
    paypalRefundMode = 'ok';
    expect((await cancel(o.id)).status).toBe(200);
  });
});

describe('the rest of the lifecycle still works with parts', () => {
  it('a fully paid (in parts) order can be picked, delivered and then not cancelled', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    await payPal(o.id);
    expect((await ctx.api.post(`/orders/${o.id}/deliver`).set(bearer(admin.token))).status).toBe(200);
    expect((await cancel(o.id)).status).toBe(409);
  });

  it('a partially paid order cannot be delivered', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    const res = await ctx.api.post(`/orders/${o.id}/deliver`).set(bearer(admin.token));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('order_not_deliverable');
  });

  it('support sees every part with its refund in the payments view', async () => {
    const o = await order(3);
    await payCard(o.id, 10000);
    await payPal(o.id, 20000);
    await cancel(o.id);
    const list = await ctx.api.get(`/payments?orderId=${o.id}`).set(bearer(admin.token));
    expect(list.body.payments).toHaveLength(2);
    for (const p of list.body.payments) expect(p.refunds).toHaveLength(1);
  });
});
