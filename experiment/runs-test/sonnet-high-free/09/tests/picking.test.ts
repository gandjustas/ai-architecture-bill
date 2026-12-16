import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../src/auth.js';
import type { PayPalClient, PaymentGateway } from '../src/gateway.js';
import type { Notification, Notifier } from '../src/notifications.js';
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

let ctx: Ctx;
let admin: Awaited<ReturnType<typeof newAdmin>>;
let alice: Awaited<ReturnType<typeof newCustomer>>;
let product: { id: number };
let refunds: string[];
let sent: Notification[];

const card: PaymentGateway = {
  async charge() {
    return { approved: true, reference: 'card-ref' };
  },
  async refund(_ref, _amount, _orderId, _currency, reason) {
    refunds.push(`card:${reason}`);
    return { approved: true, reference: 'card-refund' };
  },
};
const paypal: PayPalClient = {
  async createOrder() {
    return { id: 'PP', status: 'CREATED' };
  },
  async captureOrder() {
    return { id: 'CAP', status: 'COMPLETED' };
  },
  async refundCapture(_id, req) {
    refunds.push(`paypal:${req.noteToPayer}`);
    return { id: 'REF', status: 'COMPLETED' };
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
  refunds = [];
  sent = [];
  admin = await newAdmin(ctx);
  alice = await newCustomer(ctx);
  product = await newProduct(ctx, admin.token, 10000, 20);
});

async function order(qty = 3) {
  await addToCart(ctx, alice.token, product.id, qty);
  return (await checkout(ctx, alice.token)).body.order as { id: number };
}
const payCard = (id: number) =>
  ctx.api.post(`/orders/${id}/pay`).set(bearer(alice.token)).send({ method: 'card', card: GOOD_CARD });
const payPal = (id: number) =>
  ctx.api
    .post(`/orders/${id}/pay`)
    .set(bearer(alice.token))
    .send({ method: 'paypal', paypal: { email: 'b@example.com' } });
const startPicking = (token: string, id: number) =>
  ctx.api.post(`/orders/${id}/start-picking`).set(bearer(token));
const cancel = (token: string, id: number, body: unknown = { reason: 'Found it cheaper elsewhere' }) =>
  ctx.api.post(`/orders/${id}/cancel`).set(bearer(token)).send(body as object);
const get = async (id: number) => (await ctx.api.get(`/orders/${id}`).set(bearer(admin.token))).body.order;

describe('starting picking', () => {
  it('admin marks picking as started; the flag is visible on the order', async () => {
    const o = await order();
    await payCard(o.id);
    expect((await get(o.id)).pickingStartedAt).toBeNull();
    const res = await startPicking(admin.token, o.id);
    expect(res.status).toBe(200);
    expect(res.body.order.pickingStartedAt).toBeTruthy();
    expect(res.body.order.status).toBe('paid');
    const asOwner = await ctx.api.get(`/orders/${o.id}`).set(bearer(alice.token));
    expect(asOwner.body.order.pickingStartedAt).toBeTruthy();
  });

  it('works for an unpaid order too, but only once', async () => {
    const o = await order();
    expect((await startPicking(admin.token, o.id)).status).toBe(200);
    const again = await startPicking(admin.token, o.id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('picking_already_started');
  });

  it('only admin can do it', async () => {
    const o = await order();
    let seq = 0;
    for (const role of ['manager', 'support', 'customer'] as Role[]) {
      const email = `${role}${++seq}@staff.example.com`;
      await createUser(ctx.pool, email, 'password123', role, REGION);
      const login = await ctx.api.post('/auth/login').send({ email, password: 'password123' });
      expect((await startPicking(login.body.token, o.id)).status).toBe(403);
    }
    expect((await startPicking(alice.token, o.id)).status).toBe(403);
    expect((await ctx.api.post(`/orders/${o.id}/start-picking`)).status).toBe(401);
    expect((await get(o.id)).pickingStartedAt).toBeNull();
  });

  it('404 for unknown orders; not possible for cancelled or delivered orders', async () => {
    expect((await startPicking(admin.token, 99999)).status).toBe(404);
    const cancelled = await order();
    await cancel(alice.token, cancelled.id);
    expect((await startPicking(admin.token, cancelled.id)).status).toBe(409);

    const delivered = await order();
    await payCard(delivered.id);
    await startPicking(admin.token, delivered.id);
    expect((await ctx.api.post(`/orders/${delivered.id}/deliver`).set(bearer(admin.token))).status).toBe(200);
    expect((await get(delivered.id)).pickingStartedAt).toBeTruthy();
  });
});

describe('cancelling depends on picking', () => {
  it('a paid order can be cancelled while picking has not started', async () => {
    const o = await order(3);
    await payCard(o.id);
    const res = await cancel(alice.token, o.id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(await stockOf(ctx, product.id)).toBe(20);
  });

  it('a paid order cannot be cancelled once picking started (customer or admin): nothing changes', async () => {
    const o = await order(3);
    await payCard(o.id);
    await startPicking(admin.token, o.id);
    for (const token of [alice.token, admin.token]) {
      const res = await cancel(token, o.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('order_picking_started');
    }
    const state = await get(o.id);
    expect(state.status).toBe('paid');
    expect(state.refunds).toHaveLength(0);
    expect(state.cancelReason).toBeNull();
    expect(await stockOf(ctx, product.id)).toBe(17);
    expect(refunds).toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it('an unpaid order cannot be cancelled once picking started either', async () => {
    const o = await order(3);
    await startPicking(admin.token, o.id);
    const res = await cancel(alice.token, o.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('order_picking_started');
    expect((await get(o.id)).status).toBe('pending');
    expect(await stockOf(ctx, product.id)).toBe(17);
  });

  it('an order in picking can still be paid, and stays uncancellable', async () => {
    const o = await order();
    await startPicking(admin.token, o.id);
    expect((await payCard(o.id)).status).toBe(200);
    expect((await cancel(alice.token, o.id)).status).toBe(409);
  });

  it('picking and cancel racing each other end in one consistent state', async () => {
    const o = await order(3);
    await payCard(o.id);
    const [pick, canc] = await Promise.all([startPicking(admin.token, o.id), cancel(alice.token, o.id)]);
    const state = await get(o.id);
    if (canc.status === 200) {
      expect(pick.status).toBe(409);
      expect(state.status).toBe('cancelled');
      expect(state.pickingStartedAt).toBeNull();
      expect(await stockOf(ctx, product.id)).toBe(20);
    } else {
      expect(pick.status).toBe(200);
      expect(canc.status).toBe(409);
      expect(state.status).toBe('paid');
      expect(state.refunds).toHaveLength(0);
      expect(await stockOf(ctx, product.id)).toBe(17);
    }
  });
});

describe('cancellation reason', () => {
  it('is stored on the order, passed to the card refund and put into the notification', async () => {
    const o = await order(3);
    await payCard(o.id);
    const res = await cancel(alice.token, o.id, { reason: '  Ordered by mistake ' });
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ cancelReason: 'Ordered by mistake', cancelledBy: alice.id });
    expect(res.body.order.refunds[0]).toMatchObject({ status: 'succeeded', reason: 'Ordered by mistake' });
    expect(refunds).toEqual(['card:Ordered by mistake']);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain('Reason: Ordered by mistake');
    expect(sent[0]!.body).toContain('refunded');
  });

  it('goes to PayPal as the note to the payer (max 255 chars)', async () => {
    const o = await order();
    await payPal(o.id);
    const long = 'x'.repeat(400);
    expect((await cancel(alice.token, o.id, { reason: long })).status).toBe(200);
    expect(refunds).toEqual([`paypal:${'x'.repeat(255)}`]);
  });

  it('an admin cancelling for the customer is recorded, and the customer sees the reason', async () => {
    const o = await order();
    await payCard(o.id);
    const res = await cancel(admin.token, o.id, { reason: 'Item recalled by the supplier' });
    expect(res.body.order).toMatchObject({ cancelReason: 'Item recalled by the supplier', cancelledBy: admin.id });
    expect(sent[0]!.email).toBe(alice.email);
    expect(sent[0]!.body).toContain('Item recalled by the supplier');
    const asOwner = await ctx.api.get(`/orders/${o.id}`).set(bearer(alice.token));
    expect(asOwner.body.order.cancelReason).toBe('Item recalled by the supplier');
  });

  it('is also stored and sent when an unpaid order is cancelled (no refund)', async () => {
    const o = await order();
    const res = await cancel(alice.token, o.id, { reason: 'Changed my mind' });
    expect(res.body.order.cancelReason).toBe('Changed my mind');
    expect(res.body.order.refunds).toHaveLength(0);
    expect(sent[0]!.body).toContain('Reason: Changed my mind');
    expect(sent[0]!.body).not.toContain('refunded');
  });

  it('support sees the reason on the refund in the payments view', async () => {
    const o = await order();
    await payCard(o.id);
    await cancel(alice.token, o.id, { reason: 'Too slow delivery' });
    const email = 'sup@example.com';
    await createUser(ctx.pool, email, 'password123', 'support', REGION);
    const login = await ctx.api.post('/auth/login').send({ email, password: 'password123' });
    const list = await ctx.api.get('/payments').set(bearer(login.body.token));
    expect(list.body.payments[0].refunds[0].reason).toBe('Too slow delivery');
  });

  it.each([
    [undefined],
    [{}],
    [{ reason: '' }],
    [{ reason: '   ' }],
    [{ reason: 42 }],
    [{ reason: 'x'.repeat(501) }],
  ])('a missing or invalid reason (%j) is a 400 and changes nothing', async (body) => {
    const o = await order(3);
    await payCard(o.id);
    const res = await ctx.api.post(`/orders/${o.id}/cancel`).set(bearer(alice.token)).send(body as object);
    expect(res.status).toBe(400);
    const state = await get(o.id);
    expect(state.status).toBe('paid');
    expect(state.refunds).toHaveLength(0);
    expect(await stockOf(ctx, product.id)).toBe(17);
    expect(refunds).toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it('a failed refund does not store the cancellation reason on the order', async () => {
    const o = await order();
    await payCard(o.id);
    const failing = await setup(
      { ...card, async refund() { return { approved: false, reason: 'nope' }; } },
      paypal,
      notifier,
    );
    try {
      const res = await failing.api
        .post(`/orders/${o.id}/cancel`)
        .set(bearer(alice.token))
        .send({ reason: 'Whatever' });
      expect(res.status).toBe(502);
    } finally {
      await failing.pool.end();
    }
    const state = await get(o.id);
    expect(state.status).toBe('paid');
    expect(state.cancelReason).toBeNull();
    expect(state.refunds[0]).toMatchObject({ status: 'failed', reason: 'Whatever' });
  });
});
