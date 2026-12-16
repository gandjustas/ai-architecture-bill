import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { calculateDiscount, discountForPercent, normalizePromoCode } from '../src/modules/orders/pricing';
import { HttpError } from '../src/errors';
import {
  addToCart,
  app,
  cancel,
  MOSCOW_ADDRESS,
  checkout,
  createAdmin,
  createProduct,
  getCart,
  getOrder,
  getProduct,
  goodCard,
  pay,
  registerUser,
} from './helpers';

describe('pricing helpers (unit)', () => {
  it('caps any discount percent at 50%', () => {
    expect(discountForPercent(100000, 60)).toBe(50000);
    expect(discountForPercent(100000, 50)).toBe(50000);
    expect(discountForPercent(100000, 10)).toBe(10000);
    expect(discountForPercent(100000, 0)).toBe(0);
  });

  it('rounds the discount down to whole minor units', () => {
    expect(discountForPercent(9999, 10)).toBe(999);
    expect(discountForPercent(500001, 10)).toBe(50000);
  });

  it('applies the larger of the two discounts without stacking', () => {
    const withPromo = calculateDiscount(600000, 'RUB', 'SALE20');
    expect(withPromo.amount).toBe(120000); // 20% beats the 10% volume discount
    expect(withPromo.promoCode).toBe('SALE20');

    const withoutPromo = calculateDiscount(600000, 'RUB', null);
    expect(withoutPromo.amount).toBe(60000); // volume discount alone
  });

  it('normalizes the promo code and rejects unknown ones', () => {
    expect(normalizePromoCode(undefined)).toBeNull();
    expect(normalizePromoCode('')).toBeNull();
    expect(normalizePromoCode('  sale20 ')).toBe('SALE20');
    expect(() => normalizePromoCode('GIMME5')).toThrow(HttpError);
    try {
      normalizePromoCode('GIMME5');
    } catch (error) {
      expect((error as HttpError).status).toBe(400);
    }
  });
});

describe('checkout discount (integration)', () => {
  it('charges the plain sum below the volume threshold', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 450000, stock: 5 }); // 4500 RUB
    await addToCart(customer.token, product.id, 1);

    const order = await checkout(customer.token);

    expect(order.subtotal).toBe(450000);
    expect(order.discount).toBe(0);
    expect(order.total).toBe(450000);
    expect(order.promoCode).toBeNull();
  });

  it('applies a 10% volume discount above 5000 RUB, but not at exactly 5000', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const atThreshold = await createProduct(admin.token, { price: 500000, stock: 5 }); // exactly 5000 RUB
    const above = await createProduct(admin.token, { price: 600000, stock: 5 }); // 6000 RUB

    await addToCart(customer.token, atThreshold.id, 1);
    const noDiscount = await checkout(customer.token);
    expect(noDiscount.subtotal).toBe(500000);
    expect(noDiscount.discount).toBe(0); // "больше 5000" — exactly 5000 gets nothing
    expect(noDiscount.total).toBe(500000);

    await addToCart(customer.token, above.id, 1);
    const discounted = await checkout(customer.token);
    expect(discounted.subtotal).toBe(600000);
    expect(discounted.discount).toBe(60000);
    expect(discounted.total).toBe(540000);
    expect(discounted.promoCode).toBeNull();
  });

  it('SALE20 gives 20% and is stored on the order', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 100000, stock: 5 });
    await addToCart(customer.token, product.id, 1);

    const order = await checkout(customer.token, { promoCode: 'SALE20' });

    expect(order.promoCode).toBe('SALE20');
    expect(order.discount).toBe(20000);
    expect(order.total).toBe(80000);

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.promoCode).toBe('SALE20');
    expect(stored.body.total).toBe(80000);
  });

  it('discounts do not stack: SALE20 wins over the volume discount', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 600000, stock: 5 });
    await addToCart(customer.token, product.id, 1);

    const order = await checkout(customer.token, { promoCode: 'SALE20' });

    expect(order.subtotal).toBe(600000);
    expect(order.discount).toBe(120000); // 20%, not 30%
    expect(order.total).toBe(480000);
  });

  it('accepts the promo code in any case and with surrounding spaces', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 100000, stock: 5 });
    await addToCart(customer.token, product.id, 1);

    const order = await checkout(customer.token, { promoCode: '  sale20 ' });

    expect(order.promoCode).toBe('SALE20');
    expect(order.total).toBe(80000);
  });

  it('rejects an unknown promo code and keeps the cart intact', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 100000, stock: 5 });
    await addToCart(customer.token, product.id, 1);

    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ promoCode: 'GIMME5', deliveryAddress: MOSCOW_ADDRESS });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/promo/i);

    // The cart survived and the stock was not touched.
    expect((await getCart(customer.token)).items).toHaveLength(1);
    expect((await getProduct(product.id)).stock).toBe(5);
  });

  it('rounds the discount down to whole kopecks', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 500001, stock: 5 });
    await addToCart(customer.token, product.id, 1);

    const order = await checkout(customer.token);

    expect(order.subtotal).toBe(500001);
    expect(order.discount).toBe(50000); // floor(50000.1)
    expect(order.total).toBe(450001);
  });
});

describe('payment, refund and the minimum rule work with the discounted total', () => {
  it('charges and refunds the discounted amount', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 600000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token, { promoCode: 'SALE20' }); // total 480000

    const paid = await pay(customer.token, order.id, goodCard);
    expect(paid.status).toBe(200);
    expect(paid.body.payment.amount).toBe(480000);
    expect(paid.body.order.total).toBe(480000);

    const cancelled = await cancel(customer.token, order.id, 'Too pricey even with a discount');
    expect(cancelled.status).toBe(200);
    expect((cancelled.body.refunds as { amount: number }[])[0].amount).toBe(480000);
  });

  it('the minimum payable amount is checked against the discounted total', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 11000, stock: 5 }); // 110 RUB
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token, { promoCode: 'SALE20' }); // 88 RUB after the discount

    expect(order.total).toBe(8800);

    const res = await pay(customer.token, order.id, goodCard);
    expect(res.status).toBe(422);
    expect(res.body.total).toBe(8800);
    expect(res.body.minimum).toBe(10000);
    expect(res.body.currency).toBe('RUB');
  });

  it('without a promo the same cart stays payable', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 11000, stock: 5 }); // 110 RUB
    await addToCart(customer.token, product.id, 1);
    const plain = await checkout(customer.token);

    expect(plain.total).toBe(11000);

    const paid = await pay(customer.token, plain.id, goodCard);
    expect(paid.status).toBe(200);
  });
});
