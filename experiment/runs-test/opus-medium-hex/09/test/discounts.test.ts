import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Order } from '../src/orders/domain/order';
import { parsePromoCode, priceOrder } from '../src/orders/domain/pricing';
import { bearer, setupTestApp, VALID_CARD, ADDRESS } from './helpers';

describe('pricing policy (domain)', () => {
  it('no discount up to and including 5000 RUB without a promo code', () => {
    expect(priceOrder(4999_99, 'RUB', null)).toEqual({ subtotalKopecks: 4999_99, discount: null, totalKopecks: 4999_99 });
    expect(priceOrder(5000_00, 'RUB', null).discount).toBeNull();
  });

  it('10% volume discount when the subtotal is greater than 5000 RUB', () => {
    expect(priceOrder(5000_01, 'RUB', null)).toEqual({
      subtotalKopecks: 5000_01,
      discount: { type: 'volume', percent: 10, amountKopecks: 500_00 },
      totalKopecks: 4500_01,
    });
  });

  it('volume threshold for USD / EUR is 100', () => {
    expect(priceOrder(100_00, 'USD', null).discount).toBeNull();
    expect(priceOrder(100_01, 'USD', null).discount).toMatchObject({ type: 'volume', amountKopecks: 10_00 });
    expect(priceOrder(200_00, 'EUR', null).discount).toMatchObject({ type: 'volume', amountKopecks: 20_00 });
  });

  it('SALE20 gives 20% regardless of the amount', () => {
    expect(priceOrder(1000_00, 'RUB', 'SALE20')).toEqual({
      subtotalKopecks: 1000_00,
      discount: { type: 'promo_code', percent: 20, amountKopecks: 200_00 },
      totalKopecks: 800_00,
    });
  });

  it('discounts do not stack: the larger one (20%) wins over volume (10%)', () => {
    const price = priceOrder(10000_00, 'RUB', 'SALE20');
    expect(price.discount).toEqual({ type: 'promo_code', percent: 20, amountKopecks: 2000_00 });
    expect(price.totalKopecks).toBe(8000_00);
  });

  it('discount is rounded down to whole kopecks', () => {
    expect(priceOrder(999, 'RUB', 'SALE20').discount!.amountKopecks).toBe(199);
  });

  it('promo codes are case-insensitive; unknown codes are rejected; empty means none', () => {
    expect(parsePromoCode(' sale20 ')).toBe('SALE20');
    expect(parsePromoCode('')).toBeNull();
    expect(parsePromoCode(undefined)).toBeNull();
    expect(() => parsePromoCode('FREE100')).toThrow(/unknown promo code/);
    expect(() => parsePromoCode(42)).toThrow();
  });

  it('order total, minimum-payment rule and stored discount use the discounted amount', () => {
    const now = new Date();
    const order = Order.place({
    deliveryAddress: { region: 'MOSCOW', city: 'Moscow', street: 'Tverskaya 1' },
      id: 'o',
      customerId: 'c',
      lines: [{ productId: 'p', productName: 'P', unitPriceKopecks: 120_00, quantity: 1, currency: 'RUB' }],
      promoCode: 'sale20',
      now,
    });
    expect(order.subtotalKopecks).toBe(120_00);
    expect(order.totalKopecks).toBe(96_00);
    expect(order.promoCode).toBe('SALE20');
    // 120 RUB before discount, 96 RUB after: below the 100 RUB minimum
    expect(() => order.assertPayable()).toThrow(/96.00 RUB is below the minimum/);
  });
});

describe('discounts end to end', () => {
  let t: Awaited<ReturnType<typeof setupTestApp>>;

  beforeAll(async () => {
    t = await setupTestApp();
  });
  afterAll(async () => {
    await t.db.close();
  });
  beforeEach(async () => {
    await t.reset();
  });

  async function checkout(token: string, priceKopecks: number, quantity: number, body: object = {}, currency = 'RUB') {
    const p = await t
      .http()
      .post('/products')
      .set(bearer(await t.adminToken()))
      .send({ name: 'Item', priceKopecks, currency, stock: 100 })
      .expect(201);
    await t.http().post('/cart/items').set(bearer(token)).send({ productId: p.body.id, quantity }).expect(201);
    return t.http().post('/orders').set(bearer(token)).send({ deliveryAddress: ADDRESS, ...body });
  }

  it('order over 5000 RUB gets 10%; payment and refund use the discounted total', async () => {
    const c = await t.customer();
    const res = await checkout(c.token, 3000_00, 2);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      subtotalKopecks: 6000_00,
      discount: { type: 'volume', percent: 10, amountKopecks: 600_00 },
      discountKopecks: 600_00,
      totalKopecks: 5400_00,
      promoCode: null,
    });

    const pay = await t.http().post(`/orders/${res.body.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    expect(pay.body.amountKopecks).toBe(5400_00);

    const cancel = await t.http().post(`/orders/${res.body.id}/cancel`).set(bearer(c.token)).send({ reason: 'test' }).expect(200);
    expect(cancel.body.refund.amountKopecks).toBe(5400_00);
    expect(t.notifications.sent[0].body).toContain('5400.00 RUB');
  });

  it('SALE20 entered at checkout gives 20% and the larger discount wins', async () => {
    const c = await t.customer();
    const small = await checkout(c.token, 1000_00, 1, { promoCode: 'SALE20' });
    expect(small.body).toMatchObject({ promoCode: 'SALE20', discount: { type: 'promo_code', percent: 20 }, totalKopecks: 800_00 });

    const big = await checkout(c.token, 6000_00, 1, { promoCode: 'sale20' });
    expect(big.body).toMatchObject({ subtotalKopecks: 6000_00, discount: { type: 'promo_code', amountKopecks: 1200_00 }, totalKopecks: 4800_00 });

    const fetched = await t.http().get(`/orders/${big.body.id}`).set(bearer(c.token)).expect(200);
    expect(fetched.body).toMatchObject({ totalKopecks: 4800_00, discountKopecks: 1200_00, promoCode: 'SALE20' });
  });

  it('unknown promo code fails checkout and keeps the cart and stock', async () => {
    const c = await t.customer();
    const res = await checkout(c.token, 1000_00, 1, { promoCode: 'NOPE' });
    expect(res.status).toBe(400);
    const cart = await t.http().get('/cart').set(bearer(c.token)).expect(200);
    expect(cart.body.items).toHaveLength(1);
    expect((await t.http().get('/orders').set(bearer(c.token))).body).toEqual([]);
  });

  it('minimum payment applies after the discount', async () => {
    const c = await t.customer();
    const res = await checkout(c.token, 120_00, 1, { promoCode: 'SALE20' });
    expect(res.body.totalKopecks).toBe(96_00);
    await t.http().post(`/orders/${res.body.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(422);
  });

  it('PayPal is charged the discounted total in the order currency', async () => {
    const c = await t.customer();
    const res = await checkout(c.token, 60_00, 2, {}, 'USD'); // 120 USD > 100 USD threshold
    expect(res.body).toMatchObject({ currency: 'USD', subtotalKopecks: 120_00, totalKopecks: 108_00 });
    const start = await t.http().post(`/orders/${res.body.id}/pay`).set(bearer(c.token)).send({ method: 'paypal' }).expect(202);
    expect(start.body).toMatchObject({ amountKopecks: 108_00, currency: 'USD' });
  });
});
