import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../src/auth.js';
import type { PayPalClient, PaymentGateway } from '../src/gateway.js';
import type { Notification, Notifier } from '../src/notifications.js';
import { netOfDiscount, returnAmount } from '../src/refunds.js';
import { createUser } from '../src/users.js';
import {
  GOOD_CARD,
  REGION,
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

describe('returnAmount (pure)', () => {
  it('without a discount it is just the value of the items', () => {
    expect(returnAmount(0, 30000, 0)).toBe(30000);
    expect(returnAmount(30000, 10000, 0)).toBe(10000);
  });

  it('applies the order discount to the returned items', () => {
    expect(returnAmount(0, 30000, 20)).toBe(24000);
    expect(returnAmount(0, 10000, 10)).toBe(9000);
  });

  it('refunds of all items add up to exactly the order total, never more', () => {
    const cases: [number[], number][] = [
      [[3333, 3333, 3335, 3335], 20],
      [[19995, 1, 1, 1, 1, 1], 20],
      [[777, 333, 1, 1, 12345], 10],
      [[1, 1, 1, 1, 1, 1, 1], 20],
      [[999_999, 1], 10],
    ];
    for (const [prices, pct] of cases) {
      const subtotal = prices.reduce((a, b) => a + b, 0);
      const total = netOfDiscount(subtotal, pct);
      expect(total).toBe(subtotal - Math.floor((subtotal * pct) / 100)); // same rounding as at checkout
      let gross = 0;
      let refunded = 0;
      for (const p of prices) {
        const part = returnAmount(gross, p, pct);
        expect(part).toBeGreaterThanOrEqual(0);
        refunded += part;
        gross += p;
        expect(refunded).toBeLessThanOrEqual(total);
      }
      expect(refunded).toBe(total);
    }
  });

  it('the order of returns does not change the total', () => {
    const prices = [4, 1, 17, 333, 9];
    const pct = 20;
    const total = netOfDiscount(prices.reduce((a, b) => a + b, 0), pct);
    for (const order of [prices, [...prices].reverse(), [333, 4, 9, 1, 17]]) {
      let gross = 0;
      let sum = 0;
      for (const p of order) {
        sum += returnAmount(gross, p, pct);
        gross += p;
      }
      expect(sum).toBe(total);
    }
  });
});

let ctx: Ctx;
let admin: Awaited<ReturnType<typeof newAdmin>>;
let alice: Awaited<ReturnType<typeof newCustomer>>;
let manager: Person;
let calls: string[];
let sent: Notification[];
let cardMode: 'ok' | 'throw' | 'decline';
let paypalMode: 'ok' | 'throw' | 'fail';
type Person = { id: number; email: string; token: string };

const card: PaymentGateway = {
  async charge(_c, amount) {
    calls.push(`card:${amount}`);
    return { approved: true, reference: `card-${calls.length}` };
  },
  async refund(_ref, amount, _o, _cur, reason) {
    calls.push(`card-refund:${amount}:${reason}`);
    if (cardMode === 'throw') throw new Error('card down');
    if (cardMode === 'decline') return { approved: false, reason: 'refund_rejected' };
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
  async refundCapture(_id, req) {
    calls.push(`paypal-refund:${req.amount.value}:${req.noteToPayer}`);
    if (paypalMode === 'throw') throw new Error('paypal down');
    if (paypalMode === 'fail') return { id: 'R', status: 'FAILED', statusDetails: 'DECLINED' };
    return { id: 'PP-REFUND', status: 'COMPLETED' };
  },
};
const notifier: Notifier = {
  async send(n) {
    sent.push(n);
  },
};

let seq = 0;
async function person(role: Role, region: string | null): Promise<Person> {
  const email = `${role}${++seq}@refunds.example.com`;
  const user = await createUser(ctx.pool, email, 'password123', role, region);
  const login = await ctx.api.post('/auth/login').send({ email, password: 'password123' });
  return { id: user.id, email, token: login.body.token };
}

beforeAll(async () => {
  ctx = await setup(card, paypal, notifier);
});
afterAll(() => ctx.pool.end());
beforeEach(async () => {
  await reset(ctx.pool);
  calls = [];
  sent = [];
  cardMode = 'ok';
  paypalMode = 'ok';
  admin = await newAdmin(ctx);
  alice = await newCustomer(ctx);
  manager = await person('manager', REGION);
});

const STOCK = 50;
/**
 * Order: 2 x A (300.00) + 3 x B (100.00) = 900.00, SALE20 -> total 720.00 (every returned
 * item gets the same 20% off: A costs 240.00, B costs 80.00 net).
 */
async function setupOrder(opts: { promo?: boolean } = {}) {
  const a = await newProduct(ctx, admin.token, 30000, STOCK, 'A');
  const b = await newProduct(ctx, admin.token, 10000, STOCK, 'B');
  await addToCart(ctx, alice.token, a.id, 2);
  await addToCart(ctx, alice.token, b.id, 3);
  const res = await checkout(ctx, alice.token, opts.promo === false ? {} : { promoCode: 'SALE20' });
  expect(res.status).toBe(201);
  return { a, b, order: res.body.order as { id: number; totalKopecks: number } };
}
const payCard = (id: number, amount?: number) =>
  ctx.api
    .post(`/orders/${id}/pay`)
    .set(bearer(alice.token))
    .send({ method: 'card', card: GOOD_CARD, ...(amount === undefined ? {} : { amountKopecks: amount }) });
const payPal = (id: number, amount?: number) =>
  ctx.api
    .post(`/orders/${id}/pay`)
    .set(bearer(alice.token))
    .send({ method: 'paypal', paypal: { email: 'p@example.com' }, ...(amount === undefined ? {} : { amountKopecks: amount }) });
const refund = (who: { token: string }, orderId: number, items: unknown, reason: unknown = 'customer returned items') =>
  ctx.api.post(`/orders/${orderId}/refunds`).set(bearer(who.token)).send({ items, reason } as object);
const complete = (who: { token: string }, orderId: number, returnId: number) =>
  ctx.api.post(`/orders/${orderId}/refunds/${returnId}/complete`).set(bearer(who.token));
const cancel = (orderId: number, token = alice.token) =>
  ctx.api.post(`/orders/${orderId}/cancel`).set(bearer(token)).send({ reason: 'cancel after refund' });
const getOrder = async (id: number, token = admin.token) =>
  (await ctx.api.get(`/orders/${id}`).set(bearer(token))).body.order;

describe('refunding some items', () => {
  it('returns money for the returned items at the order discount, puts them back on the shelf, keeps the order', async () => {
    const { a, order } = await setupOrder();
    await payCard(order.id);
    expect(order.totalKopecks).toBe(72000);
    expect(await stockOf(ctx, a.id)).toBe(STOCK - 2);
    calls = [];

    const res = await refund(manager, order.id, [{ productId: a.id, quantity: 1 }], 'Scratched');
    expect(res.status).toBe(201);
    expect(res.body.return).toMatchObject({
      status: 'completed',
      amountKopecks: 24000, // 300.00 less the 20% of the order discount
      refundedKopecks: 24000,
      outstandingKopecks: 0,
      reason: 'Scratched',
      createdBy: manager.id,
      items: [{ productId: a.id, quantity: 1 }],
    });
    expect(calls).toEqual(['card-refund:24000:Scratched']);
    expect(await stockOf(ctx, a.id)).toBe(STOCK - 1);

    const o = res.body.order;
    expect(o.status).toBe('paid'); // not cancelled
    expect(o.items.find((i: { productId: number }) => i.productId === a.id).returnedQuantity).toBe(1);
    expect(o.returns).toHaveLength(1);
    // the order itself is untouched
    expect(o.totalKopecks).toBe(72000);
    expect(o.paidKopecks).toBe(72000);

    // the customer is told
    expect(sent).toHaveLength(1);
    expect(sent[0]!.email).toBe(alice.email);
    expect(sent[0]!.body).toContain('240.00 RUB');
    expect(sent[0]!.body).toContain('1 returned item ');
    expect(sent[0]!.body).toContain('Scratched');
  });

  it('several refunds add up to what was paid and not a kopeck more', async () => {
    const { a, b, order } = await setupOrder();
    await payCard(order.id);
    const r1 = await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]);
    const r2 = await refund(manager, order.id, [{ productId: b.id, quantity: 3 }]);
    const r3 = await refund(admin, order.id, [{ productId: a.id, quantity: 1 }]);
    expect([r1, r2, r3].map((r) => r.status)).toEqual([201, 201, 201]);
    expect([r1, r2, r3].map((r) => r.body.return.amountKopecks)).toEqual([24000, 24000, 24000]);
    const o = await getOrder(order.id);
    expect(o.refundedKopecks).toBe(72000);
    expect(o.refundedKopecks).toBe(o.paidKopecks);
    expect(o.returns).toHaveLength(3);
    expect(await stockOf(ctx, a.id)).toBe(STOCK);
    expect(await stockOf(ctx, b.id)).toBe(STOCK);

    // nothing is left to return
    const more = await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]);
    expect(more.status).toBe(409);
    expect(more.body.error.code).toBe('refund_exceeds_item');
    expect(more.body.error.details).toMatchObject({ productId: a.id, requested: 1, available: 0 });
  });

  it('without a discount the refund is the plain value of the items', async () => {
    const { b, order } = await setupOrder({ promo: false });
    await payCard(order.id);
    const res = await refund(manager, order.id, [{ productId: b.id, quantity: 2 }]);
    expect(res.body.return.amountKopecks).toBe(20000);
  });

  it('a request for several products at once is one refund', async () => {
    const { a, b, order } = await setupOrder();
    await payCard(order.id);
    const res = await refund(manager, order.id, [
      { productId: b.id, quantity: 1 },
      { productId: a.id, quantity: 1 },
    ]);
    expect(res.status).toBe(201);
    expect(res.body.return.amountKopecks).toBe(32000); // (300 + 100) less 20%
    expect(res.body.return.items).toHaveLength(2);
    expect(calls.filter((c) => c.startsWith('card-refund'))).toHaveLength(1);
  });

  it('rounds like checkout: refunds of single items add up to exactly the total', async () => {
    const a = await newProduct(ctx, admin.token, 3333, STOCK, 'A');
    const b = await newProduct(ctx, admin.token, 3335, STOCK, 'B');
    await addToCart(ctx, alice.token, a.id, 2);
    await addToCart(ctx, alice.token, b.id, 2);
    const order = (await checkout(ctx, alice.token, { promoCode: 'SALE20' })).body.order; // 13336 -> 10669
    expect(order.totalKopecks).toBe(10669);
    await payCard(order.id);
    let sum = 0;
    for (const [p, n] of [[a, 2], [b, 2]] as const) {
      for (let i = 0; i < n; i++) {
        const res = await refund(manager, order.id, [{ productId: p.id, quantity: 1 }]);
        expect(res.status).toBe(201);
        sum += res.body.return.amountKopecks;
      }
    }
    expect(sum).toBe(10669);
    expect((await getOrder(order.id)).refundedKopecks).toBe(10669);
  });

  it('a refund worth zero kopecks still returns the item and calls no provider', async () => {
    const a = await newProduct(ctx, admin.token, 19995, STOCK, 'A');
    const b = await newProduct(ctx, admin.token, 1, STOCK, 'B');
    await addToCart(ctx, alice.token, a.id, 1);
    await addToCart(ctx, alice.token, b.id, 5);
    const order = (await checkout(ctx, alice.token, { promoCode: 'SALE20' })).body.order; // 20000 -> 16000
    await payCard(order.id);
    await refund(manager, order.id, [{ productId: b.id, quantity: 4 }]);
    calls = [];
    const res = await refund(manager, order.id, [{ productId: b.id, quantity: 1 }]);
    expect(res.status).toBe(201);
    expect(res.body.return).toMatchObject({ amountKopecks: 0, status: 'completed' });
    expect(calls).toEqual([]);
    expect(await stockOf(ctx, b.id)).toBe(STOCK);
  });

  it('also works for delivered orders (returns after delivery)', async () => {
    const { a, order } = await setupOrder();
    await payCard(order.id);
    await ctx.api.post(`/orders/${order.id}/deliver`).set(bearer(admin.token));
    const res = await refund(manager, order.id, [{ productId: a.id, quantity: 2 }]);
    expect(res.status).toBe(201);
    expect(res.body.order.status).toBe('delivered');
    expect(await stockOf(ctx, a.id)).toBe(STOCK);
  });

  it('a partial refund does not block picking or delivery', async () => {
    const { a, order } = await setupOrder();
    await payCard(order.id);
    await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]);
    expect((await ctx.api.post(`/orders/${order.id}/start-picking`).set(bearer(admin.token))).status).toBe(200);
    expect((await ctx.api.post(`/orders/${order.id}/deliver`).set(bearer(admin.token))).status).toBe(200);
  });

  it('is visible to the customer and to managers (without payment details)', async () => {
    const { a, order } = await setupOrder();
    await payCard(order.id);
    await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]);
    const asCustomer = await getOrder(order.id, alice.token);
    expect(asCustomer.returns[0]).toMatchObject({ amountKopecks: 24000, status: 'completed' });
    expect(asCustomer.refunds).toHaveLength(1);
    const asManager = await getOrder(order.id, manager.token);
    expect(asManager.returns[0].amountKopecks).toBe(24000);
    expect(asManager.payments).toBeUndefined();
    expect(asManager.refunds).toBeUndefined();
  });
});

describe('refund spread over several payments', () => {
  async function paidInParts() {
    const s = await setupOrder();
    await payCard(s.order.id, 30000);
    await payPal(s.order.id, 42000);
    calls = [];
    return s;
  }

  it('is taken from the payments in the order they were made, each through its own provider', async () => {
    const { a, b, order } = await paidInParts();
    const r1 = await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]); // 240.00
    expect(calls).toEqual(['card-refund:24000:customer returned items']);
    expect(r1.body.return.refundedKopecks).toBe(24000);

    calls = [];
    await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]); // 240.00: 60.00 card + 180.00 PayPal
    expect(calls).toEqual(['card-refund:6000:customer returned items', 'paypal-refund:180.00:customer returned items']);

    calls = [];
    await refund(manager, order.id, [{ productId: b.id, quantity: 3 }]); // 240.00 all from PayPal
    expect(calls).toEqual(['paypal-refund:240.00:customer returned items']);

    const o = await getOrder(order.id);
    expect(o.refundedKopecks).toBe(72000);
    const perPayment = new Map<number, number>();
    for (const f of o.refunds) perPayment.set(f.paymentId, (perPayment.get(f.paymentId) ?? 0) + f.amountKopecks);
    expect([...perPayment.values()].sort((x, y) => x - y)).toEqual([30000, 42000]); // never more than a payment holds
    expect(o.returns.map((r: { refundedKopecks: number }) => r.refundedKopecks)).toEqual([24000, 24000, 24000]);
  });

  it('every refund row points to the return it belongs to', async () => {
    const { a, order } = await paidInParts();
    await refund(manager, order.id, [{ productId: a.id, quantity: 2 }]); // 480.00 = 300.00 card + 180.00 PayPal
    const o = await getOrder(order.id);
    expect(o.refunds).toHaveLength(2);
    expect(o.refunds.map((f: { returnId: number }) => f.returnId)).toEqual([o.returns[0].id, o.returns[0].id]);
    expect(o.refunds.map((f: { method: string }) => f.method)).toEqual(['card', 'paypal']);
  });
});

describe('who may refund items and when', () => {
  it('only a manager or admin of the order region', async () => {
    const { a, order } = await setupOrder();
    await payCard(order.id);
    calls = [];
    const support = await person('support', REGION);
    const otherManager = await person('manager', 'elsewhere');
    const otherAdmin = await person('admin', 'elsewhere');
    const noRegion = await person('manager', null);
    const items = [{ productId: a.id, quantity: 1 }];
    expect((await refund(alice, order.id, items)).status).toBe(403);
    expect((await refund(support, order.id, items)).status).toBe(403);
    expect((await ctx.api.post(`/orders/${order.id}/refunds`).send({ items, reason: 'x' })).status).toBe(401);
    for (const who of [otherManager, otherAdmin, noRegion]) {
      expect((await refund(who, order.id, items)).status).toBe(404);
    }
    expect(calls).toEqual([]);
    expect(await stockOf(ctx, a.id)).toBe(STOCK - 2);
    expect((await refund(admin, order.id, items)).status).toBe(201);
  });

  it('not for orders that are pending or cancelled', async () => {
    const { a, order } = await setupOrder();
    const items = [{ productId: a.id, quantity: 1 }];
    const pending = await refund(manager, order.id, items);
    expect(pending.status).toBe(409);
    expect(pending.body.error.code).toBe('order_not_refundable');
    await cancel(order.id);
    expect((await refund(manager, order.id, items)).status).toBe(409);
  });

  it('input is validated and nothing changes on errors', async () => {
    const { a, order } = await setupOrder();
    await payCard(order.id);
    calls = [];
    for (const items of [
      undefined,
      [],
      'A',
      [{ productId: a.id }],
      [{ productId: a.id, quantity: 0 }],
      [{ productId: a.id, quantity: 1.5 }],
      [{ productId: a.id, quantity: '1' }],
      [{ productId: 'x', quantity: 1 }],
      [{ productId: a.id, quantity: 1 }, { productId: a.id, quantity: 1 }],
      [{ productId: 99999, quantity: 1 }],
      [null],
    ]) {
      expect((await refund(manager, order.id, items)).status).toBe(400);
    }
    for (const reason of [null, '', '  ', 5, 'x'.repeat(501)]) {
      expect((await refund(manager, order.id, [{ productId: a.id, quantity: 1 }], reason)).status).toBe(400);
    }
    expect((await refund(manager, order.id, [{ productId: a.id, quantity: 3 }])).status).toBe(409); // bought 2
    expect(calls).toEqual([]);
    expect(await stockOf(ctx, a.id)).toBe(STOCK - 2);
    expect((await getOrder(order.id)).returns).toEqual([]);
  });

  it('a product that is not in the order cannot be refunded through it', async () => {
    const { order } = await setupOrder();
    await payCard(order.id);
    const other = await newProduct(ctx, admin.token, 100, 5);
    expect((await refund(manager, order.id, [{ productId: other.id, quantity: 1 }])).status).toBe(400);
  });
});

describe('cancelling after partial refunds', () => {
  it('refunds only what is left and returns only the items that are still with the customer', async () => {
    const { a, b, order } = await setupOrder();
    await payCard(order.id);
    await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]); // 240.00 back, A stock +1
    calls = [];
    const res = await cancel(order.id);
    expect(res.status).toBe(200);
    expect(calls).toEqual(['card-refund:48000:cancel after refund']); // 720.00 - 240.00
    expect(res.body.order.refundedKopecks).toBe(72000);
    expect(await stockOf(ctx, a.id)).toBe(STOCK); // not restocked twice
    expect(await stockOf(ctx, b.id)).toBe(STOCK);
    expect(sent.at(-1)!.body).toContain('720.00 RUB');
  });

  it('cancelling after everything was returned refunds nothing more', async () => {
    const { a, b, order } = await setupOrder();
    await payCard(order.id);
    await refund(manager, order.id, [{ productId: a.id, quantity: 2 }, { productId: b.id, quantity: 3 }]);
    calls = [];
    const res = await cancel(order.id);
    expect(res.status).toBe(200);
    expect(calls).toEqual([]);
    expect(await stockOf(ctx, a.id)).toBe(STOCK);
    expect(await stockOf(ctx, b.id)).toBe(STOCK);
    expect(res.body.order.refundedKopecks).toBe(72000);
  });

  it('cancelling a multi-payment order after a partial refund spreads the rest over the payments', async () => {
    const { a, order } = await setupOrder();
    await payCard(order.id, 30000);
    await payPal(order.id, 42000);
    await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]); // 24000 from the card
    calls = [];
    await cancel(order.id);
    expect(calls).toEqual(['card-refund:6000:cancel after refund', 'paypal-refund:420.00:cancel after refund']);
  });
});

describe('when a provider fails', () => {
  it('a refused refund returns nothing: no items back, no stock, a failed attempt is recorded; retry works', async () => {
    const { a, order } = await setupOrder();
    await payCard(order.id);
    cardMode = 'decline';
    const res = await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('refund_failed');
    expect(await stockOf(ctx, a.id)).toBe(STOCK - 2);
    let o = await getOrder(order.id);
    expect(o.items.find((i: { productId: number }) => i.productId === a.id).returnedQuantity).toBe(0);
    expect(o.returns).toHaveLength(1);
    expect(o.returns[0]).toMatchObject({ status: 'failed', refundedKopecks: 0, failureReason: 'refund_rejected' });
    expect(o.refunds[0]).toMatchObject({ status: 'failed' });
    expect(o.refundedKopecks).toBe(0);
    expect(sent).toHaveLength(0);

    cardMode = 'ok';
    const retry = await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]);
    expect(retry.status).toBe(201);
    expect(retry.body.return.amountKopecks).toBe(24000);
    o = await getOrder(order.id);
    expect(o.refundedKopecks).toBe(24000);
    expect(await stockOf(ctx, a.id)).toBe(STOCK - 1);
  });

  it('an unreachable provider also changes nothing', async () => {
    const { a, order } = await setupOrder();
    await payCard(order.id);
    cardMode = 'throw';
    const res = await refund(manager, order.id, [{ productId: a.id, quantity: 1 }]);
    expect(res.status).toBe(502);
    expect(await stockOf(ctx, a.id)).toBe(STOCK - 2);
    expect((await getOrder(order.id)).refundedKopecks).toBe(0);
  });

  describe('midway through several payments', () => {
    async function failedMidway() {
      const s = await setupOrder();
      await payCard(s.order.id, 30000);
      await payPal(s.order.id, 42000);
      paypalMode = 'fail';
      calls = [];
      // 2 x A = 480.00: 300.00 from the card (done), 180.00 from PayPal (fails)
      const res = await refund(manager, s.order.id, [{ productId: s.a.id, quantity: 2 }]);
      return { ...s, res };
    }

    it('keeps what was refunded, returns the goods, reports the outstanding amount', async () => {
      const { a, order, res } = await failedMidway();
      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe('refund_incomplete');
      expect(res.body.error.details).toMatchObject({ refundedKopecks: 30000, outstandingKopecks: 18000 });
      expect(calls).toEqual(['card-refund:30000:customer returned items', 'paypal-refund:180.00:customer returned items']);
      const o = await getOrder(order.id);
      expect(o.returns[0]).toMatchObject({ status: 'incomplete', amountKopecks: 48000, refundedKopecks: 30000, outstandingKopecks: 18000 });
      expect(o.refundedKopecks).toBe(30000);
      expect(await stockOf(ctx, a.id)).toBe(STOCK); // the goods are back
      expect(sent).toHaveLength(0);
    });

    it('blocks further refunds and cancelling until it is finished', async () => {
      const { a, order, res } = await failedMidway();
      const items = [{ productId: a.id, quantity: 1 }];
      const another = await refund(manager, order.id, [{ productId: (await getOrder(order.id)).items[1].productId, quantity: 1 }]);
      expect(another.status).toBe(409);
      expect(another.body.error.code).toBe('refund_incomplete');
      const canc = await cancel(order.id);
      expect(canc.status).toBe(409);
      expect(canc.body.error.code).toBe('refund_incomplete');
      expect(items).toHaveLength(1);
      expect(res.body.error.details.returnId).toBeGreaterThan(0);
    });

    it('can be finished once the provider works: only the outstanding part is refunded', async () => {
      const { order, res } = await failedMidway();
      const returnId = res.body.error.details.returnId as number;
      const still = await complete(manager, order.id, returnId);
      expect(still.status).toBe(502);
      expect(still.body.error.details.outstandingKopecks).toBe(18000);

      paypalMode = 'ok';
      calls = [];
      const done = await complete(admin, order.id, returnId);
      expect(done.status).toBe(200);
      expect(calls).toEqual(['paypal-refund:180.00:customer returned items']); // the card is not refunded again
      expect(done.body.return).toMatchObject({ status: 'completed', refundedKopecks: 48000, outstandingKopecks: 0 });
      expect(done.body.order.refundedKopecks).toBe(48000);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toContain('480.00 RUB');

      // finished refunds cannot be finished again, and the order is usable again
      const again = await complete(manager, order.id, returnId);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('refund_not_incomplete');
      expect((await cancel(order.id)).status).toBe(200);
    });

    it('completing is limited to the right people, order and refund', async () => {
      const { order, res } = await failedMidway();
      const returnId = res.body.error.details.returnId as number;
      const support = await person('support', REGION);
      const stranger = await person('manager', 'elsewhere');
      paypalMode = 'ok';
      expect((await complete(alice, order.id, returnId)).status).toBe(403);
      expect((await complete(support, order.id, returnId)).status).toBe(403);
      expect((await complete(stranger, order.id, returnId)).status).toBe(404);
      expect((await complete(manager, order.id, 99999)).status).toBe(404);
      expect((await complete(manager, 99999, returnId)).status).toBe(404);
      expect((await ctx.api.post(`/orders/${order.id}/refunds/${returnId}/complete`)).status).toBe(401);
      expect((await getOrder(order.id)).returns[0].status).toBe('incomplete');
    });
  });
});

describe('concurrent refunds', () => {
  it('can never refund the same items twice', async () => {
    const { a, order } = await setupOrder();
    await payCard(order.id);
    const results = await Promise.all([
      refund(manager, order.id, [{ productId: a.id, quantity: 2 }]),
      refund(admin, order.id, [{ productId: a.id, quantity: 2 }]),
      refund(manager, order.id, [{ productId: a.id, quantity: 1 }]),
    ]);
    const ok = results.filter((r) => r.status === 201);
    const refundedUnits = ok.reduce((t, r) => t + r.body.return.items[0].quantity, 0);
    expect(refundedUnits).toBeLessThanOrEqual(2);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    const o = await getOrder(order.id);
    expect(o.refundedKopecks).toBeLessThanOrEqual(o.paidKopecks);
    expect(await stockOf(ctx, a.id)).toBe(STOCK - 2 + refundedUnits);
  });
});
