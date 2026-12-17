import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyDiscountPercent,
  calculateDiscount,
} from '../src/domain/orders/order';
import {
  auth,
  createProductAsAdmin,
  getPaymentRow,
  getRefundRow,
  registerAndLogin,
  setupTestEnv,
  teardownTestEnv,
  TestEnv,
  uniqueEmail,
} from './helpers';

const APPROVED_CARD = '4111111111111111';

describe('order discount calculation', () => {
  // ------------------------------------------------- pure domain rules ----

  it('computes discounts purely: bigger wins, 50% cap, RUB threshold', () => {
    expect(applyDiscountPercent(10000, 10)).toBe(1000);
    // Cap: 80% must not exceed 50% of the subtotal.
    expect(applyDiscountPercent(10000, 80)).toBe(5000);
    // Cap with an odd subtotal: 50% rounded down.
    expect(applyDiscountPercent(10001, 90)).toBe(5000);

    // Strictly above 5000 RUB (500000 kopecks) -> 10%.
    expect(calculateDiscount(500000, 'RUB').discountCents).toBe(0);
    expect(calculateDiscount(500001, 'RUB')).toMatchObject({ percent: 10, discountCents: 50000 });

    // Promo beats the big-order discount; discounts are not stacked.
    expect(calculateDiscount(600000, 'RUB', 'SALE20')).toMatchObject({
      percent: 20,
      discountCents: 120000,
    });

    // The 10% rule is denominated in rubles: non-RUB orders get no
    // big-order discount.
    expect(calculateDiscount(600000, 'EUR').discountCents).toBe(0);
    expect(calculateDiscount(600000, 'USD', 'SALE20').discountCents).toBe(120000);
  });

  // ------------------------------------------------------ HTTP scenarios ----

  let env: TestEnv;
  let adminToken: string;
  let buyerToken: string;

  beforeAll(async () => {
    env = await setupTestEnv();
    adminToken = (await registerAndLogin(env, uniqueEmail('admin'), 'admin')).token;
    buyerToken = (await registerAndLogin(env, uniqueEmail('buyer'))).token;
  });

  afterAll(async () => {
    await teardownTestEnv(env);
  });

  async function checkout(name: string, priceCents: number, currency = 'RUB', quantity = 1, promoCode?: string) {
    const product = await createProductAsAdmin(env, adminToken, {
      name,
      priceCents,
      stock: 20,
      currency,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity });
    const res = await env
      .api()
      .post('/api/orders')
      .set(auth(buyerToken))
      .send(promoCode ? { promoCode } : {});
    if (res.status !== 201) {
      throw new Error(`Checkout failed (${res.status}): ${JSON.stringify(res.body)}`);
    }
    return res.body;
  }

  it('applies 10% to RUB orders above 5000 rubles', async () => {
    const order = await checkout('Big RUB order', 600000); // 6000.00 RUB
    expect(order.subtotalCents).toBe(600000);
    expect(order.discountCents).toBe(60000);
    expect(order.totalCents).toBe(540000);
    expect(order.promoCode).toBeNull();
  });

  it('does not apply the big-order discount at exactly 5000 rubles', async () => {
    const order = await checkout('Exactly 5000 RUB', 500000);
    expect(order.discountCents).toBe(0);
    expect(order.totalCents).toBe(500000);
  });

  it('applies 20% with promo code SALE20 even on small orders', async () => {
    const order = await checkout('Small with promo', 10000, 'RUB', 1, 'SALE20');
    expect(order.subtotalCents).toBe(10000);
    expect(order.discountCents).toBe(2000);
    expect(order.totalCents).toBe(8000);
    expect(order.promoCode).toBe('SALE20');
  });

  it('prefers the larger discount and never stacks them', async () => {
    // 20% (promo) beats 10% (big order); the total is not 30%.
    const order = await checkout('Big with promo', 600000, 'RUB', 1, 'SALE20');
    expect(order.discountCents).toBe(120000);
    expect(order.totalCents).toBe(480000);
  });

  it('normalizes the promo code (case and whitespace)', async () => {
    const order = await checkout('Promo normalized', 10000, 'RUB', 1, ' sale20 ');
    expect(order.discountCents).toBe(2000);
    expect(order.promoCode).toBe('SALE20');
  });

  it('rejects unknown promo codes with 400', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Unknown promo item',
      priceCents: 10000,
      stock: 5,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });

    const res = await env
      .api()
      .post('/api/orders')
      .set(auth(buyerToken))
      .send({ promoCode: 'SUMMER' });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('SUMMER');

    // Failed checkout leaves the cart untouched; clean it up so that
    // subsequent tests start with an empty cart.
    await env.api().delete('/api/cart').set(auth(buyerToken));
  });

  it('pays and refunds the discounted total', async () => {
    const order = await checkout('Discounted pay item', 600000);
    expect(order.totalCents).toBe(540000);

    const pay = await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });
    expect(pay.status).toBe(200);

    const payment = await getPaymentRow(env, order.id);
    expect(payment.amount_cents).toBe(540000);

    const cancel = await env
      .api()
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: 'discounted refund check' });
    expect(cancel.status).toBe(200);

    const refund = await getRefundRow(env, order.id);
    expect(refund.amount_cents).toBe(540000);
  });

  it('checks the minimum payable amount against the discounted total', async () => {
    // Subtotal 110.00 RUB with SALE20 -> total 88.00 RUB < 100 RUB minimum.
    const tooSmall = await checkout('Below min after discount', 11000, 'RUB', 1, 'SALE20');
    expect(tooSmall.totalCents).toBe(8800);
    const paySmall = await env
      .api()
      .post(`/api/orders/${tooSmall.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });
    expect(paySmall.status).toBe(400);

    // Subtotal 125.00 RUB with SALE20 -> total exactly 100.00 RUB -> payable.
    const exact = await checkout('At min after discount', 12500, 'RUB', 1, 'SALE20');
    expect(exact.totalCents).toBe(10000);
    const payExact = await env
      .api()
      .post(`/api/orders/${exact.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });
    expect(payExact.status).toBe(200);
    expect(payExact.body.status).toBe('paid');
  });

  it('does not apply the big-order discount to non-RUB orders', async () => {
    const order = await checkout('Big EUR order', 600000, 'EUR');
    expect(order.currency).toBe('EUR');
    expect(order.discountCents).toBe(0);
    expect(order.totalCents).toBe(600000);
  });
});