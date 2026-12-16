import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PayPalClient, PaymentGateway } from '../src/gateway.js';
import type { Notification, Notifier } from '../src/notifications.js';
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

let cardCalls: string[];
let paypalCalls: string[];
let sent: Notification[];
let cardRefund: 'ok' | 'decline' | 'throw';
let paypalRefund: 'ok' | 'fail' | 'throw';
let notifierFails: boolean;

const card: PaymentGateway = {
  async charge(_c, amount, orderId) {
    cardCalls.push(`charge:${orderId}:${amount}`);
    return { approved: true, reference: `card-charge-${orderId}` };
  },
  async refund(ref, amount, orderId) {
    cardCalls.push(`refund:${ref}:${amount}:${orderId}`);
    if (cardRefund === 'throw') throw new Error('card gateway down');
    if (cardRefund === 'decline') return { approved: false, reason: 'refund_rejected' };
    return { approved: true, reference: `card-refund-${orderId}` };
  },
};

const paypal: PayPalClient = {
  async createOrder() {
    return { id: 'PP-ORDER', status: 'CREATED' };
  },
  async captureOrder() {
    return { id: 'PP-CAPTURE', status: 'COMPLETED' };
  },
  async refundCapture(captureId, req) {
    paypalCalls.push(`refund:${captureId}:${req.amount.value}:${req.invoiceId}`);
    if (paypalRefund === 'throw') throw new Error('paypal down');
    if (paypalRefund === 'fail') return { id: 'R', status: 'FAILED', statusDetails: 'REFUND_FAILED' };
    return { id: 'PP-REFUND', status: 'COMPLETED' };
  },
};

const notifier: Notifier = {
  async send(n) {
    if (notifierFails) throw new Error('smtp down');
    sent.push(n);
  },
};

beforeAll(async () => {
  ctx = await setup(card, paypal, notifier);
});
afterAll(() => ctx.pool.end());
beforeEach(async () => {
  await reset(ctx.pool);
  cardCalls = [];
  paypalCalls = [];
  sent = [];
  cardRefund = 'ok';
  paypalRefund = 'ok';
  notifierFails = false;
  admin = await newAdmin(ctx);
  alice = await newCustomer(ctx);
});

async function order(opts: { price?: number; qty?: number; stock?: number } = {}) {
  const p = await newProduct(ctx, admin.token, opts.price ?? 5000, opts.stock ?? 10);
  await addToCart(ctx, alice.token, p.id, opts.qty ?? 3);
  const o = (await checkout(ctx, alice.token)).body.order as { id: number; totalKopecks: number };
  return { product: p, order: o };
}
const payCard = (id: number) =>
  ctx.api.post(`/orders/${id}/pay`).set(bearer(alice.token)).send({ method: 'card', card: GOOD_CARD });
const payPal = (id: number) =>
  ctx.api
    .post(`/orders/${id}/pay`)
    .set(bearer(alice.token))
    .send({ method: 'paypal', paypal: { email: 'buyer@example.com' } });
const cancel = (token: string, id: number) => ctx.api.post(`/orders/${id}/cancel`).set(bearer(token)).send({ reason: 'changed my mind' });
const deliver = (token: string, id: number) => ctx.api.post(`/orders/${id}/deliver`).set(bearer(token));
const get = async (id: number) =>
  (await ctx.api.get(`/orders/${id}`).set(bearer(alice.token))).body.order;

describe('delivery', () => {
  it('admin marks a paid order as delivered', async () => {
    const { order: o } = await order();
    await payCard(o.id);
    const res = await deliver(admin.token, o.id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('delivered');
    expect(res.body.order.deliveredAt).toBeTruthy();
    expect((await get(o.id)).status).toBe('delivered');
  });

  it('customers cannot mark orders as delivered', async () => {
    const { order: o } = await order();
    await payCard(o.id);
    expect((await deliver(alice.token, o.id)).status).toBe(403);
    expect((await deliver('bad-token', o.id)).status).toBe(401);
    expect((await get(o.id)).status).toBe('paid');
  });

  it('only paid orders can be delivered', async () => {
    const { order: o } = await order();
    const pending = await deliver(admin.token, o.id);
    expect(pending.status).toBe(409);
    expect(pending.body.error.code).toBe('order_not_deliverable');
    await payCard(o.id);
    expect((await deliver(admin.token, o.id)).status).toBe(200);
    expect((await deliver(admin.token, o.id)).status).toBe(409); // already delivered

    const { order: o2 } = await order();
    await cancel(alice.token, o2.id);
    expect((await deliver(admin.token, o2.id)).status).toBe(409);
    expect((await deliver(admin.token, 99999)).status).toBe(404);
  });

  it('a delivered order cannot be cancelled: no refund, stock and status unchanged', async () => {
    const { order: o, product } = await order({ qty: 3 });
    await payCard(o.id);
    await deliver(admin.token, o.id);
    cardCalls = [];

    for (const token of [alice.token, admin.token]) {
      const res = await cancel(token, o.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('order_not_cancellable');
    }
    expect(cardCalls).toEqual([]);
    expect(await stockOf(ctx, product.id)).toBe(7);
    const after = await get(o.id);
    expect(after.status).toBe('delivered');
    expect(after.refunds).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('delivered orders can be filtered by status', async () => {
    const { order: o } = await order();
    await payCard(o.id);
    await deliver(admin.token, o.id);
    const res = await ctx.api.get('/orders?status=delivered').set(bearer(admin.token));
    expect(res.body.orders.map((x: { id: number }) => x.id)).toEqual([o.id]);
  });
});

describe('cancelling a paid order', () => {
  it('refunds through the card gateway that took the payment, restocks and notifies', async () => {
    const { order: o, product } = await order({ price: 5000, qty: 3 });
    await payCard(o.id);
    expect(await stockOf(ctx, product.id)).toBe(7);
    cardCalls = [];

    const res = await cancel(alice.token, o.id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.order.cancelledAt).toBeTruthy();
    expect(res.body.order.refunds).toHaveLength(1);
    expect(res.body.order.refunds[0]).toMatchObject({ method: 'card', amountKopecks: 15000, status: 'succeeded' });
    expect(cardCalls).toEqual([`refund:card-charge-${o.id}:15000:${o.id}`]);
    expect(paypalCalls).toEqual([]);
    expect(await stockOf(ctx, product.id)).toBe(10);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ userId: alice.id, email: alice.email });
    expect(sent[0]!.subject).toContain(`#${o.id}`);
    expect(sent[0]!.body).toContain('150.00 RUB');
  });

  it('refunds through PayPal when the order was paid with PayPal', async () => {
    const { order: o, product } = await order({ price: 19990, qty: 1 });
    await payPal(o.id);
    cardCalls = [];
    const res = await cancel(alice.token, o.id);
    expect(res.status).toBe(200);
    expect(res.body.order.refunds[0]).toMatchObject({ method: 'paypal', amountKopecks: 19990, status: 'succeeded' });
    expect(paypalCalls).toEqual([`refund:PP-CAPTURE:199.90:order-${o.id}`]);
    expect(cardCalls).toEqual([]);
    expect(await stockOf(ctx, product.id)).toBe(10);
  });

  it('an admin can cancel the customer order; the customer gets the notification', async () => {
    const { order: o, product } = await order({ qty: 2 });
    await payCard(o.id);
    const res = await cancel(admin.token, o.id);
    expect(res.status).toBe(200);
    expect(await stockOf(ctx, product.id)).toBe(10);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.email).toBe(alice.email);
  });

  it("another customer cannot cancel it (404) and nothing is refunded", async () => {
    const { order: o } = await order();
    await payCard(o.id);
    cardCalls = [];
    const bob = await newCustomer(ctx);
    expect((await cancel(bob.token, o.id)).status).toBe(404);
    expect(cardCalls).toEqual([]);
    expect((await get(o.id)).status).toBe('paid');
  });

  it('refunds only once for repeated or concurrent cancels and restocks once', async () => {
    const { order: o, product } = await order({ qty: 4 });
    await payCard(o.id);
    cardCalls = [];
    const results = await Promise.all([
      cancel(alice.token, o.id),
      cancel(alice.token, o.id),
      cancel(admin.token, o.id),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(cardCalls.filter((c) => c.startsWith('refund'))).toHaveLength(1);
    expect(await stockOf(ctx, product.id)).toBe(10);
    expect(sent).toHaveLength(1);
    const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM refunds');
    expect(rows[0].n).toBe(1);
  });

  it('a declined refund keeps the order paid, stock deducted, and records the failed attempt', async () => {
    const { order: o, product } = await order({ qty: 3 });
    await payCard(o.id);
    cardRefund = 'decline';
    const res = await cancel(alice.token, o.id);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('refund_failed');
    const after = await get(o.id);
    expect(after.status).toBe('paid');
    expect(after.cancelledAt).toBeNull();
    expect(await stockOf(ctx, product.id)).toBe(7);
    expect(after.refunds).toHaveLength(1);
    expect(after.refunds[0]).toMatchObject({ status: 'failed', failureReason: 'refund_rejected' });
    expect(sent).toHaveLength(0);

    // the customer can retry once the provider works again
    cardRefund = 'ok';
    const retry = await cancel(alice.token, o.id);
    expect(retry.status).toBe(200);
    expect(await stockOf(ctx, product.id)).toBe(10);
    expect((await get(o.id)).refunds.map((r: { status: string }) => r.status)).toEqual(['failed', 'succeeded']);
  });

  it('a provider outage during refund leaves everything untouched', async () => {
    const { order: o, product } = await order({ qty: 3 });
    await payPal(o.id);
    paypalRefund = 'throw';
    const res = await cancel(alice.token, o.id);
    expect(res.status).toBe(502);
    const after = await get(o.id);
    expect(after.status).toBe('paid');
    expect(after.refunds).toHaveLength(0);
    expect(await stockOf(ctx, product.id)).toBe(7);
    expect(sent).toHaveLength(0);

    paypalRefund = 'fail';
    expect((await cancel(alice.token, o.id)).status).toBe(502);
    expect((await get(o.id)).status).toBe('paid');
  });

  it('a failing notification does not undo the cancellation', async () => {
    const { order: o, product } = await order({ qty: 3 });
    await payCard(o.id);
    notifierFails = true;
    const res = await cancel(alice.token, o.id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(await stockOf(ctx, product.id)).toBe(10);
    expect(res.body.order.refunds).toHaveLength(1);
  });
});

describe('cancelling an unpaid order', () => {
  it('needs no refund, restocks and still notifies the customer', async () => {
    const { order: o, product } = await order({ qty: 3 });
    cardCalls = [];
    const res = await cancel(alice.token, o.id);
    expect(res.status).toBe(200);
    expect(res.body.order.refunds).toHaveLength(0);
    expect(cardCalls).toEqual([]);
    expect(paypalCalls).toEqual([]);
    expect(await stockOf(ctx, product.id)).toBe(10);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).not.toContain('refunded');
  });

  it('an already cancelled order cannot be cancelled again and sends no second notification', async () => {
    const { order: o } = await order();
    await cancel(alice.token, o.id);
    expect((await cancel(alice.token, o.id)).status).toBe(409);
    expect(sent).toHaveLength(1);
  });

  it('a cancelled order can no longer be paid or delivered', async () => {
    const { order: o } = await order();
    await cancel(alice.token, o.id);
    expect((await payCard(o.id)).status).toBe(409);
    expect((await deliver(admin.token, o.id)).status).toBe(409);
  });
});
