import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StubPaymentGateway } from '../src/payment';
import { StubPayPalClient } from '../src/paypal';
import { InvalidPromoCodeError, MAX_DISCOUNT_PERCENT, priceOrder, PROMO_CODES } from '../src/pricing';
import { bearer, createProduct, loginAdmin, PUBLIC_BASE_URL, registerCustomer, setupTestApp, stockOf, VALID_CARD, ADDRESS } from './helpers';

describe('priceOrder (pure rules)', () => {
  it('no discount up to and including 5000 RUB', () => {
    expect(priceOrder(4999_99, 'RUB')).toEqual({ subtotalKopecks: 499999, discountKopecks: 0, totalKopecks: 499999, discount: null });
    expect(priceOrder(5000_00, 'RUB').discountKopecks).toBe(0);
  });

  it('10% volume discount above 5000 RUB', () => {
    expect(priceOrder(5000_01, 'RUB')).toEqual({
      subtotalKopecks: 500001,
      discountKopecks: 50000, // floor(5000.01 ₽ × 10%) = 500.00 ₽
      totalKopecks: 450001,
      discount: { type: 'volume', percent: 10, promoCode: null },
    });
    expect(priceOrder(10000_00, 'RUB').totalKopecks).toBe(9000_00);
  });

  it('volume threshold for USD and EUR is the equivalent of 5000 RUB (100)', () => {
    expect(priceOrder(100_00, 'USD').discount).toBeNull();
    expect(priceOrder(100_01, 'USD').discount?.type).toBe('volume');
    expect(priceOrder(150_00, 'EUR').discountKopecks).toBe(15_00);
  });

  it('SALE20 gives 20% regardless of the amount; code is case/space-insensitive', () => {
    expect(priceOrder(1000_00, 'RUB', 'SALE20')).toMatchObject({
      discountKopecks: 200_00,
      totalKopecks: 800_00,
      discount: { type: 'promo', percent: 20, promoCode: 'SALE20' },
    });
    expect(priceOrder(1000_00, 'RUB', '  sale20 ').discountKopecks).toBe(200_00);
  });

  it('discounts do not stack: the larger one wins', () => {
    // Both apply: 10% volume vs 20% promo → 20%, not 30%.
    const p = priceOrder(10000_00, 'RUB', 'SALE20');
    expect(p.discountKopecks).toBe(2000_00);
    expect(p.discount?.type).toBe('promo');
  });

  it('rounds the discount down to whole kopecks', () => {
    expect(priceOrder(999, 'RUB', 'SALE20')).toMatchObject({ discountKopecks: 199, totalKopecks: 800 });
  });

  it('unknown promo code is rejected', () => {
    expect(() => priceOrder(1000_00, 'RUB', 'FREE100')).toThrow(InvalidPromoCodeError);
  });

  it('discount never exceeds 50% of the subtotal', () => {
    expect(MAX_DISCOUNT_PERCENT).toBe(50);
    PROMO_CODES.TEST70 = 70;
    try {
      expect(priceOrder(1001, 'RUB', 'TEST70')).toMatchObject({ discountKopecks: 500, totalKopecks: 501 });
    } finally {
      delete PROMO_CODES.TEST70;
    }
  });
});

const cardGateway = new StubPaymentGateway();
const paypal = new StubPayPalClient(PUBLIC_BASE_URL);
const ctx = setupTestApp({ paymentGateway: cardGateway, paypalClient: paypal });

afterEach(() => {
  vi.restoreAllMocks();
});

async function cartWith(priceKopecks: number, quantity: number, currency = 'RUB') {
  const admin = await loginAdmin(ctx);
  const product = await createProduct(ctx, admin.token, { priceKopecks, stock: 100, currency });
  const buyer = await registerCustomer(ctx);
  await request(ctx.app).post('/cart/items').set(bearer(buyer.token)).send({ productId: product.id, quantity });
  return { admin, product, buyer };
}

const checkout = (token: string, body: object = {}) => request(ctx.app).post('/orders').set(bearer(token)).send({ shippingAddress: ADDRESS, ...body });

describe('checkout with discounts', () => {
  it('order without discount: total = subtotal', async () => {
    const { buyer } = await cartWith(1000_00, 3);
    const res = await checkout(buyer.token);
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({
      subtotalKopecks: 3000_00,
      discountKopecks: 0,
      totalKopecks: 3000_00,
      discount: null,
      promoCode: null,
    });
  });

  it('applies 10% above 5000 RUB', async () => {
    const { buyer } = await cartWith(2000_00, 3);
    const res = await checkout(buyer.token);
    expect(res.body.order).toMatchObject({
      subtotalKopecks: 6000_00,
      discountKopecks: 600_00,
      totalKopecks: 5400_00,
      discount: { type: 'volume', percent: 10, promoCode: null },
    });
    // Item lines keep the undiscounted prices.
    expect(res.body.order.items[0]).toMatchObject({ priceKopecks: 2000_00, quantity: 3, lineTotalKopecks: 6000_00 });
  });

  it('applies SALE20 entered at checkout; the larger discount wins', async () => {
    const small = await cartWith(1000_00, 2);
    const r1 = await checkout(small.buyer.token, { promoCode: 'sale20' });
    expect(r1.body.order).toMatchObject({
      subtotalKopecks: 2000_00,
      discountKopecks: 400_00,
      totalKopecks: 1600_00,
      discount: { type: 'promo', percent: 20, promoCode: 'SALE20' },
      promoCode: 'SALE20',
    });

    const big = await cartWith(3000_00, 3);
    const r2 = await checkout(big.buyer.token, { promoCode: 'SALE20' });
    expect(r2.body.order).toMatchObject({ subtotalKopecks: 9000_00, discountKopecks: 1800_00, totalKopecks: 7200_00 });
  });

  it('rejects an unknown promo code without creating the order', async () => {
    const { buyer, product } = await cartWith(1000_00, 2);
    const res = await checkout(buyer.token, { promoCode: 'SALE99' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_promo_code');
    expect(await stockOf(ctx, product.id)).toBe(100);
    expect((await request(ctx.app).get('/cart').set(bearer(buyer.token))).body.items).toHaveLength(1);
    expect((await checkout(buyer.token, { promoCode: 123 })).status).toBe(400);
  });

  it('works in other currencies', async () => {
    const { buyer } = await cartWith(60_00, 2, 'USD');
    const res = await checkout(buyer.token);
    expect(res.body.order).toMatchObject({ currency: 'USD', subtotalKopecks: 120_00, discountKopecks: 12_00, totalKopecks: 108_00 });
  });
});

describe('payment, refund and minimum amount use the discounted total', () => {
  it('card charge and refund use the total after discount', async () => {
    const { buyer } = await cartWith(2000_00, 3);
    const order = (await checkout(buyer.token, { promoCode: 'SALE20' })).body.order;
    expect(order.totalKopecks).toBe(4800_00);
    const charge = vi.spyOn(cardGateway, 'charge');
    const refund = vi.spyOn(cardGateway, 'refund');

    expect((await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send(VALID_CARD)).status).toBe(200);
    expect(charge.mock.calls[0][0].amountKopecks).toBe(4800_00);

    const cancel = await request(ctx.app)
      .post(`/orders/${order.id}/cancel`)
      .set(bearer(buyer.token))
      .send({ reason: 'Передумал' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.refunds[0].amountKopecks).toBe(4800_00);
    expect(refund.mock.calls[0][0].amountKopecks).toBe(4800_00);
    expect(ctx.notifier.sent[0].body).toContain('4800.00 ₽');
  });

  it('PayPal is charged the total after discount', async () => {
    const { buyer } = await cartWith(3000_00, 2);
    const order = (await checkout(buyer.token)).body.order;
    expect(order.totalKopecks).toBe(5400_00);
    const create = vi.spyOn(paypal, 'createOrder');
    const start = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send({ method: 'paypal' });
    expect(start.status).toBe(202);
    expect(create.mock.calls[0][0].purchase_units[0].amount).toEqual({ currency_code: 'RUB', value: '5400.00' });
  });

  it('the 100 RUB minimum applies to the total after discount', async () => {
    // 120 ₽ − 20% = 96 ₽ < 100 ₽ → cannot be paid
    const a = await cartWith(120_00, 1);
    const below = (await checkout(a.buyer.token, { promoCode: 'SALE20' })).body.order;
    expect(below).toMatchObject({ subtotalKopecks: 120_00, totalKopecks: 96_00 });
    const res = await request(ctx.app).post(`/orders/${below.id}/pay`).set(bearer(a.buyer.token)).send(VALID_CARD);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('amount_below_minimum');

    // 125 ₽ − 20% = 100 ₽ → exactly the minimum, payable
    const b = await cartWith(125_00, 1);
    const ok = (await checkout(b.buyer.token, { promoCode: 'SALE20' })).body.order;
    expect(ok.totalKopecks).toBe(100_00);
    expect((await request(ctx.app).post(`/orders/${ok.id}/pay`).set(bearer(b.buyer.token)).send(VALID_CARD)).status).toBe(200);
  });
});
