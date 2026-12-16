import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InvalidPromoCodeError, PROMO_CODES, priceOrder } from '../src/services/pricing';
import {
  TestContext,
  addToCart,
  bearer,
  card,
  createAdmin,
  createProduct,
  registerCustomer,
  resetData,
  setupTestContext,
  stockOf,
} from './helpers';

describe('priceOrder (pure pricing rules)', () => {
  it('no discount up to and including 5000 RUB', () => {
    expect(priceOrder(5000_00, 'RUB')).toMatchObject({ subtotalMinor: 500000, discountMinor: 0, totalMinor: 500000, discount: null });
  });

  it('10% volume discount above 5000 RUB, rounded down to a kopeck', () => {
    expect(priceOrder(5000_01, 'RUB')).toMatchObject({
      discountMinor: 50000, // 10% of 500001 = 50000.1
      totalMinor: 450001,
      discount: { type: 'volume', percent: 10, promoCode: null },
    });
  });

  it('volume threshold for USD and EUR is 100', () => {
    expect(priceOrder(100_00, 'USD').discount).toBeNull();
    expect(priceOrder(100_01, 'USD').discount?.type).toBe('volume');
    expect(priceOrder(100_01, 'EUR').discount?.type).toBe('volume');
  });

  it('SALE20 gives 20%, whatever the amount; the code is case-insensitive', () => {
    expect(priceOrder(1000_00, 'RUB', ' sale20 ')).toMatchObject({
      discountMinor: 20000,
      totalMinor: 80000,
      discount: { type: 'promo', percent: 20, promoCode: 'SALE20' },
      promoCode: 'SALE20',
    });
  });

  it('discounts do not stack: above 5000 RUB with SALE20 the 20% applies, not 30%', () => {
    expect(priceOrder(10000_00, 'RUB', 'SALE20')).toMatchObject({
      discountMinor: 200000,
      totalMinor: 800000,
      discount: { type: 'promo', percent: 20 },
    });
  });

  it('rejects unknown promo codes; an empty code means none', () => {
    expect(() => priceOrder(1000, 'RUB', 'FREE100')).toThrow(InvalidPromoCodeError);
    expect(priceOrder(1000, 'RUB', '  ').discount).toBeNull();
    expect(priceOrder(1000, 'RUB', null).promoCode).toBeNull();
  });

  it('a discount never exceeds 50% of the subtotal', () => {
    const codes = PROMO_CODES as Record<string, number>;
    codes.TEST90 = 90;
    try {
      expect(priceOrder(1000_01, 'RUB', 'TEST90')).toMatchObject({ discountMinor: 50000, totalMinor: 50001 });
    } finally {
      delete codes.TEST90;
    }
  });
});

describe('discounts at checkout', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestContext();
  });
  afterAll(async () => {
    await ctx.pool.end();
  });
  beforeEach(async () => {
    await resetData(ctx.pool);
    ctx.notifier.clear();
  });

  async function cartWith(priceMinor: number, quantity: number, currency = 'RUB') {
    const admin = await createAdmin(ctx);
    const product = await createProduct(ctx.app, admin.token, { priceMinor, stock: 100, currency });
    const customer = await registerCustomer(ctx.app);
    await addToCart(ctx.app, customer.token, product.id, quantity);
    return { admin, product, customer };
  }

  const checkout = (token: string, body?: object) => request(ctx.app).post('/orders').set(bearer(token)).send(body ?? {});

  it('applies the promo code entered at checkout', async () => {
    const { customer } = await cartWith(1000_00, 2); // 2000 RUB
    const res = await checkout(customer.token, { promoCode: 'SALE20' }).expect(201);
    expect(res.body.order).toMatchObject({
      subtotalMinor: 200000,
      discountMinor: 40000,
      totalMinor: 160000,
      discount: { type: 'promo', percent: 20, promoCode: 'SALE20' },
      promoCode: 'SALE20',
    });
  });

  it('applies the volume discount automatically above 5000 RUB', async () => {
    const { customer } = await cartWith(3000_00, 2); // 6000 RUB
    const res = await checkout(customer.token).expect(201);
    expect(res.body.order).toMatchObject({
      subtotalMinor: 600000,
      discountMinor: 60000,
      totalMinor: 540000,
      discount: { type: 'volume', percent: 10, promoCode: null },
      promoCode: null,
    });
  });

  it('above 5000 RUB with SALE20 only the larger discount applies', async () => {
    const { customer } = await cartWith(3000_00, 2);
    const res = await checkout(customer.token, { promoCode: 'SALE20' }).expect(201);
    expect(res.body.order).toMatchObject({ discountMinor: 120000, totalMinor: 480000, discount: { type: 'promo', percent: 20 } });
  });

  it('an unknown promo code fails checkout and changes nothing', async () => {
    const { customer, product } = await cartWith(1000_00, 2);
    const res = await checkout(customer.token, { promoCode: 'SALE99' }).expect(422);
    expect(res.body.error.code).toBe('invalid_promo_code');
    expect(await stockOf(ctx.app, product.id)).toBe(100);
    const cart = await request(ctx.app).get('/cart').set(bearer(customer.token)).expect(200);
    expect(cart.body.cart.items).toHaveLength(1);
  });

  it('the cart previews the discount', async () => {
    const { customer } = await cartWith(1000_00, 2);
    const plain = await request(ctx.app).get('/cart').set(bearer(customer.token)).expect(200);
    expect(plain.body.cart.pricing).toMatchObject({ subtotalMinor: 200000, discountMinor: 0, totalMinor: 200000 });
    const promo = await request(ctx.app).get('/cart?promoCode=sale20').set(bearer(customer.token)).expect(200);
    expect(promo.body.cart.pricing).toMatchObject({ discountMinor: 40000, totalMinor: 160000 });
    await request(ctx.app).get('/cart?promoCode=nope').set(bearer(customer.token)).expect(422);
  });

  it('card payment and refund use the total after discount', async () => {
    const { customer } = await cartWith(1000_00, 2);
    const order = (await checkout(customer.token, { promoCode: 'SALE20' }).expect(201)).body.order;
    const pay = await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(customer.token))
      .send({ method: 'card', card: card() })
      .expect(200);
    expect(pay.body.payment.amountMinor).toBe(160000);
    expect(ctx.cardGateway.getCharge(pay.body.payment.transactionId)?.amountMinor).toBe(160000);

    const cancel = await request(ctx.app)
      .post(`/orders/${order.id}/cancel`)
      .set(bearer(customer.token))
      .send({ reason: 'Changed my mind' })
      .expect(200);
    expect(cancel.body.refunds[0].amountMinor).toBe(160000);
    expect(ctx.notifier.sent[0].body).toContain('1600.00 ₽');
  });

  it('PayPal is asked for the total after discount', async () => {
    const { customer } = await cartWith(3000_00, 2);
    const order = (await checkout(customer.token).expect(201)).body.order;
    const start = await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(customer.token))
      .send({ method: 'paypal' })
      .expect(201);
    expect(ctx.paypal.getStubOrder(start.body.payment.providerOrderId)!.amount).toEqual({ currency_code: 'RUB', value: '5400.00' });
    ctx.paypal.approve(start.body.payment.providerOrderId);
    const cap = await request(ctx.app).post(`/orders/${order.id}/paypal/capture`).set(bearer(customer.token)).expect(200);
    expect(cap.body.payment.amountMinor).toBe(540000);
  });

  it('the minimum payment rule looks at the total after discount', async () => {
    // 120 RUB − 20% = 96 RUB < 100 RUB
    const { customer } = await cartWith(120_00, 1);
    const order = (await checkout(customer.token, { promoCode: 'SALE20' }).expect(201)).body.order;
    expect(order.totalMinor).toBe(9600);
    const res = await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(customer.token))
      .send({ method: 'card', card: card() })
      .expect(422);
    expect(res.body.error).toMatchObject({ code: 'amount_below_minimum', details: { totalMinor: 9600 } });

    // Without the code the same cart is payable.
    const other = await cartWith(120_00, 1);
    const plain = (await checkout(other.customer.token).expect(201)).body.order;
    await request(ctx.app)
      .post(`/orders/${plain.id}/pay`)
      .set(bearer(other.customer.token))
      .send({ method: 'card', card: card() })
      .expect(200);
  });

  it('works in other currencies', async () => {
    const { customer } = await cartWith(60_00, 2, 'USD'); // 120 USD
    const res = await checkout(customer.token).expect(201);
    expect(res.body.order).toMatchObject({ currency: 'USD', subtotalMinor: 12000, discountMinor: 1200, totalMinor: 10800 });
  });

  it('the database refuses a discount over half of the subtotal', async () => {
    const { customer } = await cartWith(1000_00, 1);
    const order = (await checkout(customer.token).expect(201)).body.order;
    await expect(
      ctx.pool.query(
        `UPDATE orders SET discount_minor = 60000, total_minor = 40000, discount_type = 'promo', discount_percent = 60 WHERE id = $1`,
        [order.id],
      ),
    ).rejects.toThrow(/orders_discount_check/);
  });

  it('admins see the discount on any order', async () => {
    const { customer, admin } = await cartWith(1000_00, 2);
    const order = (await checkout(customer.token, { promoCode: 'SALE20' }).expect(201)).body.order;
    const res = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(admin.token)).expect(200);
    expect(res.body.order.discount).toMatchObject({ type: 'promo', percent: 20 });
  });
});
