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
  reset,
  setup,
  stockOf,
} from './helpers.js';
import type { Ctx } from './helpers.js';

let ctx: Ctx;
let admin: Awaited<ReturnType<typeof newAdmin>>;
let alice: Awaited<ReturnType<typeof newCustomer>>;
let calls: string[];
let sent: Notification[];

const card: PaymentGateway = {
  async charge(_c, amount, orderId, currency) {
    calls.push(`card-charge:${orderId}:${amount}:${currency}`);
    return { approved: true, reference: `card-${orderId}` };
  },
  async refund(ref, amount, orderId, currency) {
    calls.push(`card-refund:${ref}:${amount}:${orderId}:${currency}`);
    return { approved: true, reference: 'card-refund' };
  },
};
const paypal: PayPalClient = {
  async createOrder(req) {
    calls.push(`pp-create:${req.amount.currencyCode}:${req.amount.value}`);
    return { id: 'PP-ORDER', status: 'CREATED' };
  },
  async captureOrder() {
    return { id: 'PP-CAPTURE', status: 'COMPLETED' };
  },
  async refundCapture(id, req) {
    calls.push(`pp-refund:${id}:${req.amount.currencyCode}:${req.amount.value}`);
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
  admin = await newAdmin(ctx);
  alice = await newCustomer(ctx);
});

async function product(currency: string | undefined, priceKopecks = 10000, stock = 10) {
  const res = await ctx.api
    .post('/products')
    .set(bearer(admin.token))
    .send({ name: `P-${currency}`, priceKopecks, stock, ...(currency ? { currency } : {}) });
  expect(res.status).toBe(201);
  return res.body.product as { id: number; currency: string; priceKopecks: number };
}
const payCard = (id: number) =>
  ctx.api.post(`/orders/${id}/pay`).set(bearer(alice.token)).send({ method: 'card', card: GOOD_CARD });
const payPal = (id: number) =>
  ctx.api
    .post(`/orders/${id}/pay`)
    .set(bearer(alice.token))
    .send({ method: 'paypal', paypal: { email: 'buyer@example.com' } });
const cancel = (id: number) => ctx.api.post(`/orders/${id}/cancel`).set(bearer(alice.token)).send({ reason: 'changed my mind' });

describe('product currency', () => {
  it('products have a currency; RUB is the default', async () => {
    expect((await product(undefined)).currency).toBe('RUB');
    expect((await product('USD')).currency).toBe('USD');
    expect((await product('EUR')).currency).toBe('EUR');
    const list = await ctx.api.get('/products');
    expect(list.body.products.map((p: { currency: string }) => p.currency)).toEqual(['RUB', 'USD', 'EUR']);
  });

  it.each([['GBP'], ['usd'], [''], [5]])('rejects unsupported currency %j', async (currency) => {
    const res = await ctx.api
      .post('/products')
      .set(bearer(admin.token))
      .send({ name: 'X', priceKopecks: 100, stock: 1, currency });
    expect(res.status).toBe(400);
  });

  it('changing a currency requires a new price', async () => {
    const p = await product('RUB', 10000);
    const bad = await ctx.api.patch(`/products/${p.id}`).set(bearer(admin.token)).send({ currency: 'USD' });
    expect(bad.status).toBe(400);
    const ok = await ctx.api
      .patch(`/products/${p.id}`)
      .set(bearer(admin.token))
      .send({ currency: 'USD', priceKopecks: 199 });
    expect(ok.status).toBe(200);
    expect(ok.body.product).toMatchObject({ currency: 'USD', priceKopecks: 199 });
    const badCur = await ctx.api
      .patch(`/products/${p.id}`)
      .set(bearer(admin.token))
      .send({ currency: 'XXX', priceKopecks: 1 });
    expect(badCur.status).toBe(400);
  });
});

describe('one currency per cart and order', () => {
  it('shows the cart currency and rejects a product in another currency', async () => {
    const rub = await product('RUB');
    const usd = await product('USD');
    const rub2 = await product('RUB');
    const first = await addToCart(ctx, alice.token, rub.id, 1);
    expect(first.body.currency).toBe('RUB');
    const mixed = await addToCart(ctx, alice.token, usd.id, 1);
    expect(mixed.status).toBe(409);
    expect(mixed.body.error.code).toBe('currency_mismatch');
    expect((await ctx.api.put(`/cart/items/${usd.id}`).set(bearer(alice.token)).send({ quantity: 1 })).status).toBe(409);
    expect((await addToCart(ctx, alice.token, rub2.id, 2)).status).toBe(201);
    const cart = await ctx.api.get('/cart').set(bearer(alice.token));
    expect(cart.body.items).toHaveLength(2);
    expect(cart.body.items.every((i: { currency: string }) => i.currency === 'RUB')).toBe(true);
  });

  it('an empty cart has no currency and any currency can be started again after clearing', async () => {
    const rub = await product('RUB');
    const eur = await product('EUR');
    expect((await ctx.api.get('/cart').set(bearer(alice.token))).body.currency).toBeNull();
    await addToCart(ctx, alice.token, rub.id, 1);
    await ctx.api.delete(`/cart/items/${rub.id}`).set(bearer(alice.token));
    const res = await addToCart(ctx, alice.token, eur.id, 1);
    expect(res.status).toBe(201);
    expect(res.body.currency).toBe('EUR');
  });

  it('currency is per customer: different customers may buy in different currencies', async () => {
    const rub = await product('RUB');
    const usd = await product('USD');
    const bob = await newCustomer(ctx);
    expect((await addToCart(ctx, alice.token, rub.id, 1)).status).toBe(201);
    expect((await addToCart(ctx, bob.token, usd.id, 1)).status).toBe(201);
  });

  it('checkout refuses a cart that became mixed after the admin re-denominated a product', async () => {
    const a = await product('RUB', 1000);
    const b = await product('RUB', 2000);
    await addToCart(ctx, alice.token, a.id, 1);
    await addToCart(ctx, alice.token, b.id, 1);
    await ctx.api.patch(`/products/${b.id}`).set(bearer(admin.token)).send({ currency: 'USD', priceKopecks: 20 });
    const res = await checkout(ctx, alice.token);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('currency_mismatch');
    // nothing was changed
    expect(await stockOf(ctx, a.id)).toBe(10);
    expect(await stockOf(ctx, b.id)).toBe(10);
    expect((await ctx.api.get('/cart').set(bearer(alice.token))).body.items).toHaveLength(2);
    const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM orders');
    expect(rows[0].n).toBe(0);
  });

  it('the order gets the currency of its products and snapshots it', async () => {
    const usd = await product('USD', 1999);
    await addToCart(ctx, alice.token, usd.id, 3);
    const res = await checkout(ctx, alice.token);
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({ currency: 'USD', totalKopecks: 5997 });
    await ctx.api
      .patch(`/products/${usd.id}`)
      .set(bearer(admin.token))
      .send({ currency: 'EUR', priceKopecks: 1 });
    const again = await ctx.api.get(`/orders/${res.body.order.id}`).set(bearer(alice.token));
    expect(again.body.order).toMatchObject({ currency: 'USD', totalKopecks: 5997 });
  });
});

describe('payment and refund in the order currency', () => {
  async function orderIn(currency: string, price = 1999, qty = 3) {
    const p = await product(currency, price);
    await addToCart(ctx, alice.token, p.id, qty);
    return (await checkout(ctx, alice.token)).body.order as { id: number; currency: string };
  }

  it('card payment and refund use the order currency', async () => {
    const o = await orderIn('USD');
    const paid = await payCard(o.id);
    expect(paid.status).toBe(200);
    expect(paid.body.order.payments[0]).toMatchObject({ currency: 'USD', amountKopecks: 5997 });
    const res = await cancel(o.id);
    expect(res.status).toBe(200);
    expect(res.body.order.refunds[0]).toMatchObject({ currency: 'USD', amountKopecks: 5997, status: 'succeeded' });
    expect(calls).toEqual([
      `card-charge:${o.id}:5997:USD`,
      `card-refund:card-${o.id}:5997:${o.id}:USD`,
    ]);
    expect(sent[0]!.body).toContain('59.97 USD');
  });

  it('PayPal payment and refund use the order currency', async () => {
    const o = await orderIn('EUR', 5000, 2);
    expect((await payPal(o.id)).status).toBe(200);
    const res = await cancel(o.id);
    expect(res.status).toBe(200);
    expect(res.body.order.refunds[0]).toMatchObject({ currency: 'EUR', method: 'paypal' });
    expect(calls).toEqual(['pp-create:EUR:100.00', 'pp-refund:PP-CAPTURE:EUR:100.00']);
    expect(sent[0]!.body).toContain('100.00 EUR');
  });

  it('RUB orders still work and are sent as RUB', async () => {
    const o = await orderIn('RUB', 12345, 1);
    expect(o.currency).toBe('RUB');
    await payPal(o.id);
    expect(calls).toEqual(['pp-create:RUB:123.45']);
  });

  it('the refund uses the currency of the payment even if the product was re-denominated later', async () => {
    const p = await product('USD', 1000);
    await addToCart(ctx, alice.token, p.id, 1);
    const o = (await checkout(ctx, alice.token)).body.order;
    await payCard(o.id);
    await ctx.api.patch(`/products/${p.id}`).set(bearer(admin.token)).send({ currency: 'EUR', priceKopecks: 5 });
    calls = [];
    expect((await cancel(o.id)).status).toBe(200);
    expect(calls).toEqual([`card-refund:card-${o.id}:1000:${o.id}:USD`]);
  });
});
