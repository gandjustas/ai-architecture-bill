import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PaymentGateway } from '../src/gateway.js';
import {
  DECLINED_CARD,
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
let chargeCalls: { amount: number; last4: string }[];
let gatewayFails = false;

const gateway: PaymentGateway = {
  async charge(card, amount) {
    chargeCalls.push({ amount, last4: card.number.slice(-4) });
    if (gatewayFails) throw new Error('boom');
    if (card.number === DECLINED_CARD.number) return { approved: false, reason: 'card_declined' };
    return { approved: true, reference: 'ref-1' };
  },
};

beforeAll(async () => {
  ctx = await setup(gateway);
});
afterAll(() => ctx.pool.end());
beforeEach(async () => {
  await reset(ctx.pool);
  chargeCalls = [];
  gatewayFails = false;
  admin = await newAdmin(ctx);
  alice = await newCustomer(ctx);
});

const pay = (token: string, orderId: number, card: object = GOOD_CARD) =>
  ctx.api.post(`/orders/${orderId}/pay`).set(bearer(token)).send({ card });
const cancel = (token: string, orderId: number) =>
  ctx.api.post(`/orders/${orderId}/cancel`).set(bearer(token));

async function orderFor(token: string, lines: [number, number][]) {
  for (const [productId, qty] of lines) await addToCart(ctx, token, productId, qty);
  const res = await checkout(ctx, token);
  expect(res.status).toBe(201);
  return res.body.order as { id: number; totalKopecks: number; status: string };
}

describe('checkout', () => {
  it('creates a pending order, deducts stock, snapshots prices and clears the cart', async () => {
    const a = await newProduct(ctx, admin.token, 19999, 10, 'A');
    const b = await newProduct(ctx, admin.token, 5, 4, 'B');
    await addToCart(ctx, alice.token, a.id, 3);
    await addToCart(ctx, alice.token, b.id, 4);

    const res = await checkout(ctx, alice.token);
    expect(res.status).toBe(201);
    const order = res.body.order;
    expect(order.status).toBe('pending');
    expect(order.userId).toBe(alice.id);
    expect(order.totalKopecks).toBe(3 * 19999 + 4 * 5);
    expect(order.items).toEqual([
      { productId: a.id, name: 'A', priceKopecks: 19999, quantity: 3 },
      { productId: b.id, name: 'B', priceKopecks: 5, quantity: 4 },
    ]);
    expect(await stockOf(ctx, a.id)).toBe(7);
    expect(await stockOf(ctx, b.id)).toBe(0);
    expect((await ctx.api.get('/cart').set(bearer(alice.token))).body.items).toHaveLength(0);

    // later price change does not alter the existing order
    await ctx.api.patch(`/products/${a.id}`).set(bearer(admin.token)).send({ priceKopecks: 1 });
    const again = await ctx.api.get(`/orders/${order.id}`).set(bearer(alice.token));
    expect(again.body.order.totalKopecks).toBe(3 * 19999 + 4 * 5);
  });

  it('rejects an empty cart with 409', async () => {
    const res = await checkout(ctx, alice.token);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('cart_empty');
  });

  it('requires authentication', async () => {
    expect((await ctx.api.post('/orders')).status).toBe(401);
  });

  it('fails atomically when any line lacks stock: nothing is deducted, cart stays', async () => {
    const a = await newProduct(ctx, admin.token, 100, 5);
    const b = await newProduct(ctx, admin.token, 100, 5);
    await addToCart(ctx, alice.token, a.id, 2);
    await addToCart(ctx, alice.token, b.id, 5);
    await ctx.api.patch(`/products/${b.id}`).set(bearer(admin.token)).send({ stock: 1 });

    const res = await checkout(ctx, alice.token);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('insufficient_stock');
    expect(res.body.error.details.items[0]).toMatchObject({ productId: b.id, requested: 5, available: 1 });
    expect(await stockOf(ctx, a.id)).toBe(5);
    expect(await stockOf(ctx, b.id)).toBe(1);
    const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM orders');
    expect(rows[0].n).toBe(0);
    expect((await ctx.api.get('/cart').set(bearer(alice.token))).body.items).toHaveLength(2);
  });

  it('never oversells: concurrent checkouts of the last unit let only one succeed', async () => {
    const p = await newProduct(ctx, admin.token, 100, 1);
    const users = await Promise.all([newCustomer(ctx), newCustomer(ctx), newCustomer(ctx), newCustomer(ctx)]);
    for (const u of users) expect((await addToCart(ctx, u.token, p.id, 1)).status).toBe(201);
    const results = await Promise.all(users.map((u) => checkout(ctx, u.token)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
    expect(await stockOf(ctx, p.id)).toBe(0);
  });

  it('a double-submitted checkout of the same cart creates one order', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    await addToCart(ctx, alice.token, p.id, 2);
    const results = await Promise.all([checkout(ctx, alice.token), checkout(ctx, alice.token)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await stockOf(ctx, p.id)).toBe(8);
  });

  it('can still check out an order of a product deleted later (history preserved)', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10, 'Gone');
    const order = await orderFor(alice.token, [[p.id, 1]]);
    await ctx.api.delete(`/products/${p.id}`).set(bearer(admin.token));
    const res = await ctx.api.get(`/orders/${order.id}`).set(bearer(alice.token));
    expect(res.body.order.items[0].name).toBe('Gone');
  });
});

describe('payment', () => {
  it('pays a pending order with a card through the gateway', async () => {
    const p = await newProduct(ctx, admin.token, 12345, 10);
    const order = await orderFor(alice.token, [[p.id, 2]]);

    const res = await pay(alice.token, order.id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.order.paidAt).toBeTruthy();
    expect(res.body.order.payments).toHaveLength(1);
    expect(res.body.order.payments[0]).toMatchObject({
      amountKopecks: 24690,
      cardLast4: '4242',
      status: 'succeeded',
    });
    expect(chargeCalls).toEqual([{ amount: 24690, last4: '4242' }]);
    // full card number is never stored or returned
    expect(JSON.stringify(res.body)).not.toContain('4242424242424242');
    const { rows } = await ctx.pool.query('SELECT * FROM payments');
    expect(JSON.stringify(rows)).not.toContain('4242424242424242');
  });

  it('a declined card returns 402, keeps the order pending and stock reserved', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const order = await orderFor(alice.token, [[p.id, 2]]);
    const res = await pay(alice.token, order.id, DECLINED_CARD);
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe('payment_declined');
    const o = await ctx.api.get(`/orders/${order.id}`).set(bearer(alice.token));
    expect(o.body.order.status).toBe('pending');
    expect(o.body.order.payments[0]).toMatchObject({ status: 'declined', failureReason: 'card_declined' });
    expect(await stockOf(ctx, p.id)).toBe(8);
    // can retry with another card
    expect((await pay(alice.token, order.id)).status).toBe(200);
  });

  it('cannot pay twice (even concurrently): the card is charged once', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const order = await orderFor(alice.token, [[p.id, 1]]);
    const results = await Promise.all([pay(alice.token, order.id), pay(alice.token, order.id), pay(alice.token, order.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(chargeCalls).toHaveLength(1);
  });

  it('only the owner can pay; others get 404', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const order = await orderFor(alice.token, [[p.id, 1]]);
    const bob = await newCustomer(ctx);
    expect((await pay(bob.token, order.id)).status).toBe(404);
    expect((await pay(admin.token, order.id)).status).toBe(404);
    expect(chargeCalls).toHaveLength(0);
  });

  it('cannot pay a cancelled order', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const order = await orderFor(alice.token, [[p.id, 1]]);
    await cancel(alice.token, order.id);
    const res = await pay(alice.token, order.id);
    expect(res.status).toBe(409);
    expect(chargeCalls).toHaveLength(0);
  });

  it.each([
    [{ ...GOOD_CARD, number: '1234 5678 9012 3456' }],
    [{ ...GOOD_CARD, number: 'abcd' }],
    [{ ...GOOD_CARD, expYear: 2001 }],
    [{ ...GOOD_CARD, expMonth: 13 }],
    [{ ...GOOD_CARD, cvc: '12' }],
    [undefined],
  ])('rejects invalid card %j with 400 and does not call the gateway', async (card) => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const order = await orderFor(alice.token, [[p.id, 1]]);
    const res = await ctx.api.post(`/orders/${order.id}/pay`).set(bearer(alice.token)).send({ card });
    expect(res.status).toBe(400);
    expect(chargeCalls).toHaveLength(0);
  });

  it('gateway outage yields 502 and the order stays pending', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const order = await orderFor(alice.token, [[p.id, 1]]);
    gatewayFails = true;
    expect((await pay(alice.token, order.id)).status).toBe(502);
    const o = await ctx.api.get(`/orders/${order.id}`).set(bearer(alice.token));
    expect(o.body.order.status).toBe('pending');
    expect(o.body.order.payments).toHaveLength(0);
  });
});

describe('cancellation', () => {
  it('cancels an unpaid order and returns stock to the warehouse', async () => {
    const a = await newProduct(ctx, admin.token, 100, 10);
    const b = await newProduct(ctx, admin.token, 100, 3);
    const order = await orderFor(alice.token, [[a.id, 4], [b.id, 3]]);
    expect(await stockOf(ctx, a.id)).toBe(6);
    expect(await stockOf(ctx, b.id)).toBe(0);

    const res = await cancel(alice.token, order.id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.order.cancelledAt).toBeTruthy();
    expect(await stockOf(ctx, a.id)).toBe(10);
    expect(await stockOf(ctx, b.id)).toBe(3);
  });

  it('cannot cancel a paid order and stock stays deducted', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const order = await orderFor(alice.token, [[p.id, 4]]);
    await pay(alice.token, order.id);
    const res = await cancel(alice.token, order.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('order_not_cancellable');
    expect(await stockOf(ctx, p.id)).toBe(6);
    const admRes = await cancel(admin.token, order.id);
    expect(admRes.status).toBe(409);
  });

  it('does not return stock twice for repeated or concurrent cancels', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const order = await orderFor(alice.token, [[p.id, 4]]);
    const results = await Promise.all([cancel(alice.token, order.id), cancel(alice.token, order.id), cancel(admin.token, order.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await stockOf(ctx, p.id)).toBe(10);
    expect((await cancel(alice.token, order.id)).status).toBe(409);
    expect(await stockOf(ctx, p.id)).toBe(10);
  });

  it('concurrent pay and cancel end in exactly one consistent state', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const order = await orderFor(alice.token, [[p.id, 4]]);
    const [payRes, cancelRes] = await Promise.all([pay(alice.token, order.id), cancel(alice.token, order.id)]);
    const final = (await ctx.api.get(`/orders/${order.id}`).set(bearer(alice.token))).body.order;
    if (final.status === 'paid') {
      expect([payRes.status, cancelRes.status]).toEqual([200, 409]);
      expect(await stockOf(ctx, p.id)).toBe(6);
    } else {
      expect(final.status).toBe('cancelled');
      expect([payRes.status, cancelRes.status]).toEqual([409, 200]);
      expect(await stockOf(ctx, p.id)).toBe(10);
    }
  });

  it("a customer cannot cancel someone else's order, but an admin can", async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const order = await orderFor(alice.token, [[p.id, 2]]);
    const bob = await newCustomer(ctx);
    expect((await cancel(bob.token, order.id)).status).toBe(404);
    expect(await stockOf(ctx, p.id)).toBe(8);
    expect((await cancel(admin.token, order.id)).status).toBe(200);
    expect(await stockOf(ctx, p.id)).toBe(10);
  });
});

describe('order visibility', () => {
  it('customers see only their own orders; admin sees all', async () => {
    const p = await newProduct(ctx, admin.token, 100, 20);
    const bob = await newCustomer(ctx);
    const o1 = await orderFor(alice.token, [[p.id, 1]]);
    const o2 = await orderFor(bob.token, [[p.id, 2]]);
    const o3 = await orderFor(alice.token, [[p.id, 3]]);

    const aliceList = await ctx.api.get('/orders').set(bearer(alice.token));
    expect(aliceList.body.orders.map((o: { id: number }) => o.id)).toEqual([o3.id, o1.id]);
    const bobList = await ctx.api.get('/orders').set(bearer(bob.token));
    expect(bobList.body.orders.map((o: { id: number }) => o.id)).toEqual([o2.id]);
    const all = await ctx.api.get('/orders').set(bearer(admin.token));
    expect(all.body.orders.map((o: { id: number }) => o.id)).toEqual([o3.id, o2.id, o1.id]);
  });

  it('customer cannot widen the list with query parameters', async () => {
    const p = await newProduct(ctx, admin.token, 100, 20);
    const bob = await newCustomer(ctx);
    await orderFor(bob.token, [[p.id, 1]]);
    const res = await ctx.api.get(`/orders?userId=${bob.id}`).set(bearer(alice.token));
    expect(res.body.orders).toHaveLength(0);
  });

  it("order details: owner and admin can read, other customers get 404", async () => {
    const p = await newProduct(ctx, admin.token, 100, 20);
    const order = await orderFor(alice.token, [[p.id, 1]]);
    const bob = await newCustomer(ctx);
    expect((await ctx.api.get(`/orders/${order.id}`).set(bearer(alice.token))).status).toBe(200);
    expect((await ctx.api.get(`/orders/${order.id}`).set(bearer(admin.token))).status).toBe(200);
    expect((await ctx.api.get(`/orders/${order.id}`).set(bearer(bob.token))).status).toBe(404);
    expect((await ctx.api.get('/orders/99999').set(bearer(alice.token))).status).toBe(404);
    expect((await ctx.api.get('/orders/abc').set(bearer(alice.token))).status).toBe(400);
    expect((await ctx.api.get(`/orders/${order.id}`)).status).toBe(401);
  });

  it('admin can filter by status', async () => {
    const p = await newProduct(ctx, admin.token, 100, 20);
    const o1 = await orderFor(alice.token, [[p.id, 1]]);
    const o2 = await orderFor(alice.token, [[p.id, 1]]);
    await pay(alice.token, o1.id);
    const paid = await ctx.api.get('/orders?status=paid').set(bearer(admin.token));
    expect(paid.body.orders.map((o: { id: number }) => o.id)).toEqual([o1.id]);
    const pending = await ctx.api.get('/orders?status=pending').set(bearer(admin.token));
    expect(pending.body.orders.map((o: { id: number }) => o.id)).toEqual([o2.id]);
    expect((await ctx.api.get('/orders?status=bogus').set(bearer(admin.token))).status).toBe(400);
  });
});
