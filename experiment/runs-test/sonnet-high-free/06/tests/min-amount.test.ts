import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PayPalClient, PaymentGateway } from '../src/gateway.js';
import {
  GOOD_CARD,
  addToCart,
  bearer,
  checkout,
  newAdmin,
  newCustomer,
  reset,
  setup,
  stockOf,
} from './helpers.js';
import type { Ctx } from './helpers.js';

let ctx: Ctx;
let admin: Awaited<ReturnType<typeof newAdmin>>;
let alice: Awaited<ReturnType<typeof newCustomer>>;
let providerCalls: number;

const card: PaymentGateway = {
  async charge() {
    providerCalls++;
    return { approved: true, reference: 'c' };
  },
  async refund() {
    providerCalls++;
    return { approved: true, reference: 'r' };
  },
};
const paypal: PayPalClient = {
  async createOrder() {
    providerCalls++;
    return { id: 'PP', status: 'CREATED' };
  },
  async captureOrder() {
    providerCalls++;
    return { id: 'CAP', status: 'COMPLETED' };
  },
  async refundCapture() {
    providerCalls++;
    return { id: 'REF', status: 'COMPLETED' };
  },
};

beforeAll(async () => {
  ctx = await setup(card, paypal);
});
afterAll(() => ctx.pool.end());
beforeEach(async () => {
  await reset(ctx.pool);
  providerCalls = 0;
  admin = await newAdmin(ctx);
  alice = await newCustomer(ctx);
});

async function orderTotal(currency: string, priceKopecks: number, qty = 1, stock = 10) {
  const p = await ctx.api
    .post('/products')
    .set(bearer(admin.token))
    .send({ name: 'P', priceKopecks, currency, stock });
  await addToCart(ctx, alice.token, p.body.product.id, qty);
  const res = await checkout(ctx, alice.token);
  expect(res.status).toBe(201);
  return { order: res.body.order as { id: number; totalKopecks: number }, productId: p.body.product.id as number };
}
const payCard = (id: number) =>
  ctx.api.post(`/orders/${id}/pay`).set(bearer(alice.token)).send({ method: 'card', card: GOOD_CARD });
const payPal = (id: number) =>
  ctx.api
    .post(`/orders/${id}/pay`)
    .set(bearer(alice.token))
    .send({ method: 'paypal', paypal: { email: 'buyer@example.com' } });

describe('minimum payable amount: 100 RUB / 2 USD / 2 EUR', () => {
  it.each([
    ['RUB', 9999],
    ['RUB', 1],
    ['USD', 199],
    ['EUR', 199],
  ])('an order of %s %d minor units cannot be paid by card or PayPal', async (currency, total) => {
    const { order } = await orderTotal(currency, total);
    for (const pay of [payCard, payPal]) {
      const res = await pay(order.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('amount_below_minimum');
      expect(res.body.error.details).toMatchObject({
        totalKopecks: total,
        minimumKopecks: currency === 'RUB' ? 10000 : 200,
        currency,
      });
    }
    expect(providerCalls).toBe(0); // the provider is never contacted
    const state = await ctx.api.get(`/orders/${order.id}`).set(bearer(alice.token));
    expect(state.body.order.status).toBe('pending');
    expect(state.body.order.payments).toHaveLength(0);
  });

  it.each([
    ['RUB', 10000],
    ['RUB', 10001],
    ['USD', 200],
    ['EUR', 200],
    ['EUR', 5000],
  ])('an order of exactly or above the minimum (%s %d) can be paid', async (currency, total) => {
    const { order } = await orderTotal(currency, total);
    const res = await payCard(order.id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
  });

  it('PayPal works at the boundary as well', async () => {
    const { order } = await orderTotal('USD', 200);
    expect((await payPal(order.id)).status).toBe(200);
  });

  it('the rule applies to the order total, not to the unit price', async () => {
    const small = await orderTotal('RUB', 5000, 1);
    expect((await payCard(small.order.id)).status).toBe(409);
    const { order } = await orderTotal('RUB', 5000, 2); // 2 x 50 RUB = 100 RUB
    expect(order.totalKopecks).toBe(10000);
    expect((await payCard(order.id)).status).toBe(200);
  });

  it('the thresholds are per currency (no conversion): 1.50 USD is below 2 USD although 150 > 100', async () => {
    const { order } = await orderTotal('USD', 150);
    expect((await payCard(order.id)).status).toBe(409);
  });

  it('a too small order can still be cancelled; stock goes back', async () => {
    const { order, productId } = await orderTotal('RUB', 5000, 3);
    expect(await stockOf(ctx, productId)).toBe(7);
    const res = await ctx.api.post(`/orders/${order.id}/cancel`).set(bearer(alice.token)).send({ reason: 'changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.order.refunds).toHaveLength(0);
    expect(await stockOf(ctx, productId)).toBe(10);
    expect(providerCalls).toBe(0);
  });

  it('a rejected payment leaves no payment record', async () => {
    const { order } = await orderTotal('RUB', 100);
    await payCard(order.id);
    const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM payments');
    expect(rows[0].n).toBe(0);
  });

  it('request validation still comes first: a malformed payment body is a 400', async () => {
    const { order } = await orderTotal('RUB', 100);
    const res = await ctx.api.post(`/orders/${order.id}/pay`).set(bearer(alice.token)).send({ method: 'card' });
    expect(res.status).toBe(400);
  });
});
