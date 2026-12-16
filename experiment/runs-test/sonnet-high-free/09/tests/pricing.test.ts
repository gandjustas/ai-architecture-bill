import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PayPalClient, PaymentGateway } from '../src/gateway.js';
import type { Notification, Notifier } from '../src/notifications.js';
import { MAX_DISCOUNT_PERCENT, calculatePricing, parsePromoCode } from '../src/pricing.js';
import {
  GOOD_CARD,
  addToCart,
  checkout,
  bearer,
  newAdmin,
  newCustomer,
  reset,
  setup,
  stockOf,
} from './helpers.js';
import type { Ctx } from './helpers.js';

describe('calculatePricing (pure)', () => {
  it('no discount up to and including 5000 RUB', () => {
    expect(calculatePricing(500_000, 'RUB', null)).toMatchObject({
      discountKopecks: 0,
      discountPercent: 0,
      discountType: null,
      totalKopecks: 500_000,
    });
    expect(calculatePricing(1, 'RUB', null).totalKopecks).toBe(1);
  });

  it('10% when the subtotal is strictly greater than 5000 RUB', () => {
    expect(calculatePricing(500_001, 'RUB', null)).toMatchObject({
      discountKopecks: 50_000, // floor(50000.1)
      discountPercent: 10,
      discountType: 'volume',
      totalKopecks: 450_001,
    });
    expect(calculatePricing(1_000_000, 'RUB', null).totalKopecks).toBe(900_000);
  });

  it('SALE20 gives 20% on any amount', () => {
    expect(calculatePricing(100_000, 'RUB', 'SALE20')).toMatchObject({
      discountKopecks: 20_000,
      discountPercent: 20,
      discountType: 'promo',
      promoCode: 'SALE20',
      totalKopecks: 80_000,
    });
  });

  it('discounts do not stack: the larger one wins', () => {
    const r = calculatePricing(1_000_000, 'RUB', 'SALE20'); // 10% volume vs 20% promo
    expect(r.discountPercent).toBe(20);
    expect(r.discountKopecks).toBe(200_000);
    expect(r.totalKopecks).toBe(800_000);
    expect(r.discountType).toBe('promo');
    expect(r.promoCode).toBe('SALE20');
  });

  it('rounds the discount down to a whole kopeck', () => {
    expect(calculatePricing(999, 'RUB', 'SALE20')).toMatchObject({ discountKopecks: 199, totalKopecks: 800 });
    expect(calculatePricing(1, 'RUB', 'SALE20')).toMatchObject({ discountKopecks: 0, totalKopecks: 1 });
  });

  it('the discount never exceeds 50% of the subtotal', () => {
    for (const subtotal of [1, 7, 99, 100, 12345, 500_001, 9_999_999, 123_456_789_012]) {
      for (const promo of [null, 'SALE20']) {
        const r = calculatePricing(subtotal, 'RUB', promo);
        expect(r.discountKopecks).toBeLessThanOrEqual(Math.floor(subtotal * MAX_DISCOUNT_PERCENT / 100));
        expect(r.discountPercent).toBeLessThanOrEqual(MAX_DISCOUNT_PERCENT);
        expect(r.subtotalKopecks - r.discountKopecks).toBe(r.totalKopecks);
      }
    }
  });

  it('the volume threshold is 100 USD / 100 EUR (same rate as the minimum payable amount)', () => {
    for (const cur of ['USD', 'EUR'] as const) {
      expect(calculatePricing(10_000, cur, null).discountPercent).toBe(0);
      expect(calculatePricing(10_001, cur, null).discountPercent).toBe(10);
      expect(calculatePricing(500, cur, 'SALE20').discountPercent).toBe(20);
    }
  });

  it('parses promo codes: case-insensitive, empty means none, unknown or non-string is an error', () => {
    expect(parsePromoCode('sale20')).toBe('SALE20');
    expect(parsePromoCode('  Sale20 ')).toBe('SALE20');
    expect(parsePromoCode(undefined)).toBeNull();
    expect(parsePromoCode(null)).toBeNull();
    expect(parsePromoCode('  ')).toBeNull();
    expect(() => parsePromoCode('SALE30')).toThrow();
    expect(() => parsePromoCode('toString')).toThrow();
    expect(() => parsePromoCode(20)).toThrow();
  });
});

let ctx: Ctx;
let admin: Awaited<ReturnType<typeof newAdmin>>;
let alice: Awaited<ReturnType<typeof newCustomer>>;
let charges: string[];
let sent: Notification[];

const card: PaymentGateway = {
  async charge(_c, amount, _o, currency) {
    charges.push(`card:${amount}:${currency}`);
    return { approved: true, reference: 'card-ref' };
  },
  async refund(_r, amount, _o, currency) {
    charges.push(`card-refund:${amount}:${currency}`);
    return { approved: true, reference: 'card-refund' };
  },
};
const paypal: PayPalClient = {
  async createOrder(req) {
    charges.push(`paypal:${req.amount.value}:${req.amount.currencyCode}`);
    return { id: 'PP', status: 'CREATED' };
  },
  async captureOrder() {
    return { id: 'CAP', status: 'COMPLETED' };
  },
  async refundCapture(_id, req) {
    charges.push(`paypal-refund:${req.amount.value}:${req.amount.currencyCode}`);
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
  charges = [];
  sent = [];
  admin = await newAdmin(ctx);
  alice = await newCustomer(ctx);
});

async function checkoutWith(
  items: { price: number; qty?: number; currency?: string }[],
  body?: unknown,
) {
  const ids: number[] = [];
  for (const it of items) {
    const p = await ctx.api
      .post('/products')
      .set(bearer(admin.token))
      .send({ name: 'P', priceKopecks: it.price, currency: it.currency ?? 'RUB', stock: 100 });
    ids.push(p.body.product.id);
    await addToCart(ctx, alice.token, p.body.product.id, it.qty ?? 1);
  }
  // an array body is sent as is (it must be rejected); objects get the delivery address added
  const res = Array.isArray(body)
    ? await ctx.api.post('/orders').set(bearer(alice.token)).send(body)
    : await checkout(ctx, alice.token, (body ?? {}) as object);
  return { res, ids };
}
const payCard = (id: number) =>
  ctx.api.post(`/orders/${id}/pay`).set(bearer(alice.token)).send({ method: 'card', card: GOOD_CARD });
const payPal = (id: number) =>
  ctx.api
    .post(`/orders/${id}/pay`)
    .set(bearer(alice.token))
    .send({ method: 'paypal', paypal: { email: 'b@example.com' } });

describe('checkout pricing', () => {
  it('small order without promo: no discount, totals unchanged', async () => {
    const { res } = await checkoutWith([{ price: 25000, qty: 2 }]);
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({
      subtotalKopecks: 50000,
      discountKopecks: 0,
      discountPercent: 0,
      discountType: null,
      promoCode: null,
      totalKopecks: 50000,
    });
  });

  it('exactly 5000 RUB gets no volume discount, one kopeck more does', async () => {
    const exact = await checkoutWith([{ price: 500000 }]);
    expect(exact.res.body.order).toMatchObject({ discountKopecks: 0, totalKopecks: 500000 });
    const above = await checkoutWith([{ price: 500001 }]);
    expect(above.res.body.order).toMatchObject({
      subtotalKopecks: 500001,
      discountKopecks: 50000,
      discountPercent: 10,
      discountType: 'volume',
      totalKopecks: 450001,
    });
  });

  it('the volume discount is based on the whole order, not on one line', async () => {
    const { res } = await checkoutWith([{ price: 200000, qty: 2 }, { price: 150000 }]); // 5500 RUB
    expect(res.body.order).toMatchObject({ subtotalKopecks: 550000, discountKopecks: 55000, totalKopecks: 495000 });
    // item prices are still the list prices
    expect(res.body.order.items.map((i: { priceKopecks: number }) => i.priceKopecks)).toEqual([200000, 150000]);
  });

  it('SALE20 gives 20% on a small order (any case, spaces ignored)', async () => {
    const { res } = await checkoutWith([{ price: 10000, qty: 3 }], { promoCode: ' sale20 ' });
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({
      subtotalKopecks: 30000,
      discountKopecks: 6000,
      discountPercent: 20,
      discountType: 'promo',
      promoCode: 'SALE20',
      totalKopecks: 24000,
    });
  });

  it('SALE20 on a big order is 20%, not 30%', async () => {
    const { res } = await checkoutWith([{ price: 1000000 }], { promoCode: 'SALE20' });
    expect(res.body.order).toMatchObject({ discountPercent: 20, discountKopecks: 200000, totalKopecks: 800000 });
  });

  it('empty or null promo code means no promo', async () => {
    for (const promoCode of ['', null]) {
      await reset(ctx.pool);
      admin = await newAdmin(ctx);
      alice = await newCustomer(ctx);
      const { res } = await checkoutWith([{ price: 10000 }], { promoCode });
      expect(res.status).toBe(201);
      expect(res.body.order.discountKopecks).toBe(0);
    }
  });

  it.each([[{ promoCode: 'NOPE' }], [{ promoCode: 20 }], [{ promoCode: {} }], [['SALE20']]])(
    'an invalid promo %j is a 400 and the cart and stock are untouched',
    async (body) => {
      const { res, ids } = await checkoutWith([{ price: 10000, qty: 2 }], body);
      expect(res.status).toBe(400);
      expect(await stockOf(ctx, ids[0]!)).toBe(100);
      expect((await ctx.api.get('/cart').set(bearer(alice.token))).body.items).toHaveLength(1);
      const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM orders');
      expect(rows[0].n).toBe(0);
    },
  );

  it('USD orders use the USD threshold; the promo works in any currency', async () => {
    const big = await checkoutWith([{ price: 20000, currency: 'USD' }]); // 200.00 USD
    expect(big.res.body.order).toMatchObject({ currency: 'USD', discountPercent: 10, totalKopecks: 18000 });
    const promo = await checkoutWith([{ price: 1000, currency: 'EUR' }], { promoCode: 'SALE20' });
    expect(promo.res.body.order).toMatchObject({ currency: 'EUR', discountPercent: 20, totalKopecks: 800 });
  });

  it('the discount is a snapshot: a later price change does not alter the order', async () => {
    const { res, ids } = await checkoutWith([{ price: 600000 }]);
    await ctx.api.patch(`/products/${ids[0]}`).set(bearer(admin.token)).send({ priceKopecks: 1 });
    const again = await ctx.api.get(`/orders/${res.body.order.id}`).set(bearer(alice.token));
    expect(again.body.order).toMatchObject({ subtotalKopecks: 600000, discountKopecks: 60000, totalKopecks: 540000 });
  });
});

describe('payment, refund and minimum amount use the discounted total', () => {
  it('the card is charged the discounted amount and refunded the same amount', async () => {
    const { res } = await checkoutWith([{ price: 600000 }]); // 6000 RUB -> 5400 RUB
    const id = res.body.order.id;
    const paid = await payCard(id);
    expect(paid.status).toBe(200);
    expect(paid.body.order.payments[0].amountKopecks).toBe(540000);
    const cancel = await ctx.api
      .post(`/orders/${id}/cancel`)
      .set(bearer(alice.token))
      .send({ reason: 'changed my mind' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.refunds[0].amountKopecks).toBe(540000);
    expect(charges).toEqual(['card:540000:RUB', 'card-refund:540000:RUB']);
    expect(sent[0]!.body).toContain('5400.00 RUB');
  });

  it('PayPal gets the discounted amount as a decimal string, in the order currency', async () => {
    const { res } = await checkoutWith([{ price: 10000, qty: 3, currency: 'USD' }], { promoCode: 'SALE20' });
    const id = res.body.order.id; // 300.00 USD - 20% = 240.00 USD
    expect((await payPal(id)).status).toBe(200);
    await ctx.api.post(`/orders/${id}/cancel`).set(bearer(alice.token)).send({ reason: 'x' });
    expect(charges).toEqual(['paypal:240.00:USD', 'paypal-refund:240.00:USD']);
  });

  it('the minimum payable amount is checked after the discount', async () => {
    // 120 RUB is payable ...
    const plain = await checkoutWith([{ price: 12000 }]);
    expect((await payCard(plain.res.body.order.id)).status).toBe(200);
    // ... but with SALE20 it becomes 96 RUB < 100 RUB and cannot be paid
    const promo = await checkoutWith([{ price: 12000 }], { promoCode: 'SALE20' });
    expect(promo.res.body.order.totalKopecks).toBe(9600);
    const res = await payCard(promo.res.body.order.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('amount_below_minimum');
    expect(res.body.error.details).toMatchObject({ totalKopecks: 9600, minimumKopecks: 10000 });
    expect(charges).toEqual(['card:12000:RUB']);
  });

  it('an order at exactly the minimum after the discount can be paid', async () => {
    // 125 RUB - 20% = 100 RUB
    const { res } = await checkoutWith([{ price: 12500 }], { promoCode: 'SALE20' });
    expect(res.body.order.totalKopecks).toBe(10000);
    expect((await payCard(res.body.order.id)).status).toBe(200);
  });

  it('a discounted-away-too-small order can still be cancelled', async () => {
    const { res, ids } = await checkoutWith([{ price: 12000 }], { promoCode: 'SALE20' });
    const cancel = await ctx.api
      .post(`/orders/${res.body.order.id}/cancel`)
      .set(bearer(alice.token))
      .send({ reason: 'too small' });
    expect(cancel.status).toBe(200);
    expect(await stockOf(ctx, ids[0]!)).toBe(100);
  });
});
