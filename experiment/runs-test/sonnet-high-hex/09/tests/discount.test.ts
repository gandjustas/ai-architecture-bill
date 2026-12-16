import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ADDRESS as ADDRESS } from './helpers/fixtures';
import {
  calculateDiscount,
  LARGE_ORDER_THRESHOLD,
  MAX_DISCOUNT_PERCENT,
  parsePromoCode,
  PROMO_CODES,
} from '../src/orders/domain/discount-rules';
import { Order } from '../src/orders/domain/order';
import { DomainError } from '../src/shared/kernel/errors';
import { TestEnv } from './helpers/harness';
import { RecordingCardProcessor, RecordingNotificationSender, RecordingPayPalGateway } from './helpers/recorders';

const NOW = new Date('2026-06-15T12:00:00Z');

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return 'no_error';
}

describe('discount rules (domain)', () => {
  it('thresholds are 5000 RUB, 100 USD, 100 EUR', () => {
    expect(LARGE_ORDER_THRESHOLD).toEqual({ RUB: 500000, USD: 10000, EUR: 10000 });
  });

  it('gives 10% only above the threshold, not at it', () => {
    expect(calculateDiscount(500000, 'RUB', null)).toEqual({ percent: 0, kopecks: 0 });
    expect(calculateDiscount(500001, 'RUB', null)).toEqual({ percent: 10, kopecks: 50000 });
    expect(calculateDiscount(10000, 'USD', null)).toEqual({ percent: 0, kopecks: 0 });
    expect(calculateDiscount(10001, 'USD', null)).toEqual({ percent: 10, kopecks: 1000 });
    expect(calculateDiscount(10001, 'EUR', null)).toEqual({ percent: 10, kopecks: 1000 });
    expect(calculateDiscount(9999, 'EUR', null)).toEqual({ percent: 0, kopecks: 0 });
  });

  it('gives 20% for SALE20 at any amount', () => {
    expect(calculateDiscount(10000, 'RUB', 'SALE20')).toEqual({ percent: 20, kopecks: 2000 });
    expect(calculateDiscount(1, 'USD', 'SALE20')).toEqual({ percent: 20, kopecks: 0 });
  });

  it('does not add discounts up: the larger one applies', () => {
    expect(calculateDiscount(600000, 'RUB', 'SALE20')).toEqual({ percent: 20, kopecks: 120000 });
    expect(calculateDiscount(600000, 'RUB', null)).toEqual({ percent: 10, kopecks: 60000 });
  });

  it('rounds the discount down to a whole minor unit', () => {
    expect(calculateDiscount(10003, 'RUB', 'SALE20').kopecks).toBe(2000);
    expect(calculateDiscount(10004, 'RUB', 'SALE20').kopecks).toBe(2000);
    expect(calculateDiscount(10005, 'RUB', 'SALE20').kopecks).toBe(2001);
    expect(calculateDiscount(500001, 'RUB', null).kopecks).toBe(50000);
  });

  it('never exceeds 50% of the subtotal', () => {
    const codes = PROMO_CODES as Record<string, number>;
    codes.TESTHUGE = 80;
    try {
      expect(MAX_DISCOUNT_PERCENT).toBe(50);
      expect(calculateDiscount(10001, 'RUB', 'TESTHUGE')).toEqual({ percent: 50, kopecks: 5000 });
    } finally {
      delete codes.TESTHUGE;
    }
    for (const subtotal of [1, 99, 10001, 600000, 9e15]) {
      expect(calculateDiscount(subtotal, 'RUB', 'SALE20').kopecks).toBeLessThanOrEqual(Math.floor(subtotal / 2));
    }
  });

  it('is exact for very large subtotals', () => {
    expect(calculateDiscount(9_000_000_000_000_000, 'RUB', 'SALE20').kopecks).toBe(1_800_000_000_000_000);
  });

  it('reads promo codes case-insensitively, ignores blank, and refuses unknown or non-text codes', () => {
    expect(parsePromoCode(undefined)).toBeNull();
    expect(parsePromoCode(null)).toBeNull();
    expect(parsePromoCode('')).toBeNull();
    expect(parsePromoCode('   ')).toBeNull();
    expect(parsePromoCode('SALE20')).toBe('SALE20');
    expect(parsePromoCode(' sale20 ')).toBe('SALE20');
    for (const bad of ['SALE30', 'SALE2', 'constructor', '__proto__', 'toString', 20, true, {}, ['SALE20']]) {
      expect(codeOf(() => parsePromoCode(bad))).toBe('invalid_promo_code');
    }
  });
});

describe('order pricing (domain)', () => {
  const line = (unitPriceKopecks: number, quantity = 1, currency: 'RUB' | 'USD' | 'EUR' = 'RUB') => ({
    productId: 'p1',
    productName: 'Pen',
    unitPriceKopecks,
    currency,
    quantity,
  });

  it('keeps the subtotal and charges subtotal minus discount', () => {
    const order = Order.place({ id: 'o', userId: 'u', items: [line(300000, 2)], now: NOW, deliveryAddress: ADDRESS });
    expect(order).toMatchObject({
      subtotalKopecks: 600000,
      discountKopecks: 60000,
      discountPercent: 10,
      promoCode: null,
      totalKopecks: 540000,
    });
  });

  it('sums all lines before deciding on the discount', () => {
    const order = Order.place({ id: 'o', userId: 'u', items: [line(300000), line(250000)], now: NOW, deliveryAddress: ADDRESS });
    expect(order.subtotalKopecks).toBe(550000);
    expect(order.discountPercent).toBe(10);
    expect(order.totalKopecks).toBe(495000);
  });

  it('applies the promo code, and rejects an unknown one before creating the order', () => {
    const order = Order.place({ id: 'o', userId: 'u', items: [line(20000)], now: NOW, deliveryAddress: ADDRESS, promoCode: 'sale20' });
    expect(order).toMatchObject({ promoCode: 'SALE20', discountKopecks: 4000, totalKopecks: 16000 });
    expect(codeOf(() => Order.place({ id: 'o', userId: 'u', items: [line(20000)], now: NOW, deliveryAddress: ADDRESS, promoCode: 'X' }))).toBe(
      'invalid_promo_code',
    );
  });

  it('judges the minimum payable amount by the amount after the discount', () => {
    const plain = Order.place({ id: 'o', userId: 'u', items: [line(11000)], now: NOW, deliveryAddress: ADDRESS });
    expect(() => plain.assertPayable()).not.toThrow();
    const discounted = Order.place({ id: 'o', userId: 'u', items: [line(11000)], now: NOW, deliveryAddress: ADDRESS, promoCode: 'SALE20' });
    expect(discounted.totalKopecks).toBe(8800);
    expect(codeOf(() => discounted.assertPayable())).toBe('order_below_minimum');
    const exact = Order.place({ id: 'o', userId: 'u', items: [line(12500)], now: NOW, deliveryAddress: ADDRESS, promoCode: 'SALE20' });
    expect(exact.totalKopecks).toBe(10000);
    expect(() => exact.assertPayable()).not.toThrow();
  });
});

describe('discounted orders (HTTP)', () => {
  const card = new RecordingCardProcessor();
  const paypal = new RecordingPayPalGateway();
  const mailer = new RecordingNotificationSender();
  let env: TestEnv;

  beforeAll(async () => {
    env = await TestEnv.start({ cardProcessor: card, paypalGateway: paypal, notificationSender: mailer });
  });
  afterAll(() => env.stop());
  beforeEach(async () => {
    await env.reset();
    card.refunds.length = 0;
    card.authorizations.length = 0;
    paypal.refunds.length = 0;
    paypal.currencies.length = 0;
    mailer.sent.length = 0;
  });

  async function shopper(priceKopecks: number, currency?: string, stock = 10) {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const product = await env.createProduct(admin, { priceKopecks, currency, stock });
    return { admin, customer, product };
  }
  const rows = async (sql: string, params: unknown[] = []) =>
    (await env.application.pool.query(sql, params)).rows;

  describe('pricing at checkout', () => {
    it('does not discount a small order without a promo code', async () => {
      const { customer, product } = await shopper(20000);
      const order = await env.placeOrder(customer, product.id, 2);
      expect(order).toMatchObject({
        subtotalKopecks: 40000,
        discountKopecks: 0,
        discountPercent: 0,
        promoCode: null,
        totalKopecks: 40000,
      });
    });

    it('takes 10% off an order above 5000 roubles, but not off exactly 5000', async () => {
      const { customer, product } = await shopper(300000);
      const big = await env.placeOrder(customer, product.id, 2);
      expect(big).toMatchObject({
        subtotalKopecks: 600000,
        discountKopecks: 60000,
        discountPercent: 10,
        totalKopecks: 540000,
      });

      const { customer: other, product: p2 } = await shopper(250000);
      const exact = await env.placeOrder(other, p2.id, 2);
      expect(exact).toMatchObject({ subtotalKopecks: 500000, discountKopecks: 0, totalKopecks: 500000 });
    });

    it('takes 20% off any order with SALE20, in any letter case', async () => {
      const { customer, product } = await shopper(20000);
      const order = await env.placeOrder(customer, product.id, 1, 'sale20');
      expect(order).toMatchObject({
        subtotalKopecks: 20000,
        discountKopecks: 4000,
        discountPercent: 20,
        promoCode: 'SALE20',
        totalKopecks: 16000,
      });
    });

    it('does not add the discounts up: SALE20 on a large order is 20%, not 30%', async () => {
      const { customer, product } = await shopper(300000);
      const order = await env.placeOrder(customer, product.id, 2, 'SALE20');
      expect(order).toMatchObject({ discountPercent: 20, discountKopecks: 120000, totalKopecks: 480000 });
    });

    it('ignores a blank promo code', async () => {
      const { customer, product } = await shopper(20000);
      const order = await env.placeOrder(customer, product.id, 1, '  ');
      expect(order).toMatchObject({ promoCode: null, discountKopecks: 0, totalKopecks: 20000 });
    });

    it('applies the threshold per currency: 100 USD / 100 EUR', async () => {
      const usd = await shopper(10000, 'USD');
      expect(await env.placeOrder(usd.customer, usd.product.id, 1)).toMatchObject({ discountKopecks: 0 });
      const usdBig = await shopper(6000, 'USD');
      expect(await env.placeOrder(usdBig.customer, usdBig.product.id, 2)).toMatchObject({
        subtotalKopecks: 12000,
        discountKopecks: 1200,
        totalKopecks: 10800,
      });
      const eurBig = await shopper(10001, 'EUR');
      expect(await env.placeOrder(eurBig.customer, eurBig.product.id, 1)).toMatchObject({
        discountKopecks: 1000,
        totalKopecks: 9001,
      });
    });

    it('rejects an unknown or malformed promo code and changes nothing', async () => {
      const { customer, product } = await shopper(20000);
      await env.addToCart(customer, product.id, 2);
      for (const bad of ['SALE50', 'sale 20', 20, ['SALE20'], {}, true]) {
        const reply = await env.checkout(customer, bad);
        expect(reply.status).toBe(400);
        expect(reply.body.error.code).toBe('invalid_promo_code');
      }
      expect(await env.stockOf(product.id)).toBe(10);
      expect(await rows('SELECT 1 FROM orders')).toEqual([]);
      expect((await env.call('GET', '/cart', { token: customer.token })).body.items).toHaveLength(1);

      const ok = await env.checkout(customer, 'SALE20');
      expect(ok.status).toBe(201);
    });

    it('shows the pricing in the order lists and details, and stores it', async () => {
      const { admin, customer, product } = await shopper(20000);
      const order = await env.placeOrder(customer, product.id, 1, 'SALE20');
      const one = await env.call('GET', `/orders/${order.id}`, { token: customer.token });
      expect(one.body).toMatchObject({ subtotalKopecks: 20000, discountKopecks: 4000, promoCode: 'SALE20' });
      const all = await env.call('GET', '/orders', { token: admin.token });
      expect(all.body[0]).toMatchObject({ totalKopecks: 16000, discountPercent: 20 });
      expect(await rows('SELECT subtotal_kopecks, discount_kopecks, total_kopecks, promo_code FROM orders')).toEqual([
        { subtotal_kopecks: 20000, discount_kopecks: 4000, total_kopecks: 16000, promo_code: 'SALE20' },
      ]);
    });
  });

  describe('payment, refund and minimum amount use the discounted total', () => {
    it('charges the discounted amount by card', async () => {
      const { customer, product } = await shopper(300000);
      const order = await env.placeOrder(customer, product.id, 2);
      const paid = await env.pay(customer, order.id);
      expect(paid.status).toBe(200);
      expect(card.authorizations).toEqual([{ amountKopecks: 540000, currency: 'RUB' }]);
      expect(await rows('SELECT amount_kopecks FROM payments')).toEqual([{ amount_kopecks: 540000 }]);
    });

    it('refunds the discounted amount to the card on cancel', async () => {
      const { customer, product } = await shopper(20000);
      const order = await env.placeOrder(customer, product.id, 2, 'SALE20');
      expect(order.totalKopecks).toBe(32000);
      const paid = await env.pay(customer, order.id);
      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(200);
      expect(card.refunds).toEqual([
        { reference: paid.body.paymentId, amountKopecks: 32000, currency: 'RUB', reason: 'changed my mind' },
      ]);
      expect(await rows('SELECT amount_kopecks, status FROM refunds')).toEqual([
        { amount_kopecks: 32000, status: 'succeeded' },
      ]);
      expect(await env.stockOf(product.id)).toBe(10);
    });

    it('pays and refunds the discounted amount through PayPal, in the order currency', async () => {
      const { customer, product } = await shopper(6000, 'EUR');
      const order = await env.placeOrder(customer, product.id, 2);
      expect(order.totalKopecks).toBe(10800);
      expect((await env.payWithPayPal(customer, order.id)).status).toBe(200);
      expect(paypal.currencies).toEqual(['EUR']);
      expect((await env.cancel(customer, order.id)).status).toBe(200);
      expect(paypal.refunds).toHaveLength(1);
      expect(paypal.refunds[0]).toMatchObject({ amountKopecks: 10800, currency: 'EUR' });
    });

    it('tells the customer in the notification only the amount actually returned', async () => {
      const { customer, product } = await shopper(20000);
      const order = await env.placeOrder(customer, product.id, 1, 'SALE20');
      await env.pay(customer, order.id);
      await env.cancel(customer, order.id);
      expect(mailer.sent).toHaveLength(1);
      expect(mailer.sent[0].body).toContain('160.00');
    });

    it('refuses to pay an order that the discount brought under the minimum', async () => {
      const { customer, product } = await shopper(11000);
      const plain = await env.placeOrder(customer, product.id, 1);
      expect(plain.totalKopecks).toBe(11000);
      const discounted = await env.placeOrder(customer, product.id, 1, 'SALE20');
      expect(discounted.totalKopecks).toBe(8800);

      const refused = await env.pay(customer, discounted.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('order_below_minimum');
      expect(card.authorizations).toEqual([]);
      expect(await rows('SELECT 1 FROM payments')).toEqual([]);

      expect((await env.pay(customer, plain.id)).status).toBe(200);
      // still cancellable, like any small order
      expect((await env.cancel(customer, discounted.id)).status).toBe(200);
    });

    it('accepts an order whose discounted total is exactly the minimum', async () => {
      const { customer, product } = await shopper(12500);
      const order = await env.placeOrder(customer, product.id, 1, 'SALE20');
      expect(order.totalKopecks).toBe(10000);
      expect((await env.pay(customer, order.id)).status).toBe(200);
      expect(card.authorizations).toEqual([{ amountKopecks: 10000, currency: 'RUB' }]);
    });

    it('applies the minimum per currency to the discounted total (2 USD)', async () => {
      const { customer, product } = await shopper(240, 'USD');
      const small = await env.placeOrder(customer, product.id, 1, 'SALE20');
      expect(small.totalKopecks).toBe(192);
      const reply = await env.pay(customer, small.id);
      expect(reply.status).toBe(409);
      expect(reply.body.error.code).toBe('order_below_minimum');
    });
  });
});
