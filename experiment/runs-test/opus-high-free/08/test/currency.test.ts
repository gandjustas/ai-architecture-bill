import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { formatMoney, minorToDecimal } from '../src/money';
import {
  TestContext,
  addToCart,
  bearer,
  card,
  createAdmin,
  createProduct,
  pendingOrder,
  registerCustomer,
  resetData,
  setupTestContext,
  stockOf,
} from './helpers';

const REASON = 'Changed my mind';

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

describe('product prices have a currency', () => {
  it('stores the currency with the price; RUB when not given', async () => {
    const admin = await createAdmin(ctx);
    const usd = await createProduct(ctx.app, admin.token, { name: 'Book', priceMinor: 1250, stock: 1, currency: 'USD' });
    const rub = await createProduct(ctx.app, admin.token, { name: 'Tea', priceMinor: 19990, stock: 1 });
    expect(usd).toMatchObject({ priceMinor: 1250, currency: 'USD' });
    expect(rub.currency).toBe('RUB');

    const list = await request(ctx.app).get('/products?currency=USD').expect(200);
    expect(list.body.products.map((p: { id: number }) => p.id)).toEqual([usd.id]);
  });

  it('accepts only RUB, USD and EUR', async () => {
    const admin = await createAdmin(ctx);
    await request(ctx.app)
      .post('/products')
      .set(bearer(admin.token))
      .send({ name: 'X', priceMinor: 100, stock: 1, currency: 'GBP' })
      .expect(400);
    await request(ctx.app).get('/products?currency=usd').expect(400);
  });

  it('an admin can change the price currency', async () => {
    const admin = await createAdmin(ctx);
    const p = await createProduct(ctx.app, admin.token, { priceMinor: 1000, stock: 1 });
    const res = await request(ctx.app)
      .patch(`/products/${p.id}`)
      .set(bearer(admin.token))
      .send({ priceMinor: 1500, currency: 'EUR' })
      .expect(200);
    expect(res.body.product).toMatchObject({ priceMinor: 1500, currency: 'EUR' });
  });
});

describe('one currency per cart and order', () => {
  it('refuses to put products in different currencies into one cart', async () => {
    const admin = await createAdmin(ctx);
    const rub1 = await createProduct(ctx.app, admin.token, { priceMinor: 1000, stock: 5, currency: 'RUB' });
    const rub2 = await createProduct(ctx.app, admin.token, { priceMinor: 500, stock: 5, currency: 'RUB' });
    const usd = await createProduct(ctx.app, admin.token, { priceMinor: 300, stock: 5, currency: 'USD' });
    const c = await registerCustomer(ctx.app);

    expect((await addToCart(ctx.app, c.token, rub1.id, 1)).status).toBe(200);
    const mixed = await addToCart(ctx.app, c.token, usd.id, 1);
    expect(mixed.status).toBe(409);
    expect(mixed.body.error).toMatchObject({
      code: 'currency_mismatch',
      details: { cartCurrency: 'RUB', productCurrency: 'USD' },
    });

    const ok = await addToCart(ctx.app, c.token, rub2.id, 2);
    expect(ok.status).toBe(200);
    expect(ok.body.cart).toMatchObject({ currency: 'RUB', totalMinor: 2000 });

    // Once the cart is emptied, another currency is fine.
    await request(ctx.app).delete('/cart').set(bearer(c.token)).expect(200);
    const usdCart = await addToCart(ctx.app, c.token, usd.id, 1);
    expect(usdCart.status).toBe(200);
    expect(usdCart.body.cart).toMatchObject({ currency: 'USD', totalMinor: 300 });
  });

  it('concurrent adds in different currencies cannot both land in the cart', async () => {
    const admin = await createAdmin(ctx);
    const rub = await createProduct(ctx.app, admin.token, { priceMinor: 1000, stock: 5, currency: 'RUB' });
    const eur = await createProduct(ctx.app, admin.token, { priceMinor: 1000, stock: 5, currency: 'EUR' });
    const c = await registerCustomer(ctx.app);
    const results = await Promise.all([addToCart(ctx.app, c.token, rub.id, 1), addToCart(ctx.app, c.token, eur.id, 1)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('creates the order in the currency of its products', async () => {
    const admin = await createAdmin(ctx);
    const a = await createProduct(ctx.app, admin.token, { priceMinor: 1250, stock: 5, currency: 'USD' });
    const b = await createProduct(ctx.app, admin.token, { priceMinor: 99, stock: 5, currency: 'USD' });
    const c = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c.token, a.id, 2);
    await addToCart(ctx.app, c.token, b.id, 1);
    const res = await request(ctx.app).post('/orders').set(bearer(c.token)).expect(201);
    expect(res.body.order).toMatchObject({ currency: 'USD', totalMinor: 2599 });

    const filtered = await request(ctx.app).get('/orders?currency=USD').set(bearer(admin.token)).expect(200);
    expect(filtered.body.orders).toHaveLength(1);
    const none = await request(ctx.app).get('/orders?currency=EUR').set(bearer(admin.token)).expect(200);
    expect(none.body.orders).toHaveLength(0);
  });

  it('refuses checkout if a product currency changed after it was put in the cart', async () => {
    const admin = await createAdmin(ctx);
    const a = await createProduct(ctx.app, admin.token, { priceMinor: 1000, stock: 5, currency: 'RUB' });
    const b = await createProduct(ctx.app, admin.token, { priceMinor: 1000, stock: 5, currency: 'RUB' });
    const c = await registerCustomer(ctx.app);
    await addToCart(ctx.app, c.token, a.id, 1);
    await addToCart(ctx.app, c.token, b.id, 1);
    await request(ctx.app).patch(`/products/${b.id}`).set(bearer(admin.token)).send({ currency: 'EUR', priceMinor: 12 }).expect(200);

    const cart = await request(ctx.app).get('/cart').set(bearer(c.token)).expect(200);
    expect(cart.body.cart).toMatchObject({ currency: null, totalMinor: null });

    const res = await request(ctx.app).post('/orders').set(bearer(c.token)).expect(409);
    expect(res.body.error.code).toBe('currency_mismatch');
    expect(await stockOf(ctx.app, a.id)).toBe(5);
    expect(await stockOf(ctx.app, b.id)).toBe(5);
  });
});

describe('payments and refunds in the order currency', () => {
  it('card: charged and refunded in EUR', async () => {
    const { customer, order } = await pendingOrder(ctx, 1999, 1, 'EUR');
    expect(order.currency).toBe('EUR');
    const pay = await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(customer.token))
      .send({ method: 'card', card: card() })
      .expect(200);
    expect(pay.body.payment).toMatchObject({ currency: 'EUR', amountMinor: 1999 });
    expect(ctx.cardGateway.getCharge(pay.body.payment.transactionId)).toMatchObject({ currency: 'EUR', amountMinor: 1999 });

    const cancel = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: REASON }).expect(200);
    expect(cancel.body.refunds[0]).toMatchObject({ method: 'card', status: 'succeeded', currency: 'EUR', amountMinor: 1999 });
    expect(ctx.notifier.sent[0].body).toContain('19.99 €');
  });

  it('PayPal: checkout, capture and refund in USD', async () => {
    const { customer, order } = await pendingOrder(ctx, 1250, 2, 'USD');
    const start = await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(customer.token))
      .send({ method: 'paypal' })
      .expect(201);
    expect(start.body.payment).toMatchObject({ currency: 'USD', amountMinor: 2500 });
    const ppId = start.body.payment.providerOrderId;
    expect(ctx.paypal.getStubOrder(ppId)!.amount).toEqual({ currency_code: 'USD', value: '25.00' });

    ctx.paypal.approve(ppId);
    const cap = await request(ctx.app).post(`/orders/${order.id}/paypal/capture`).set(bearer(customer.token)).expect(200);
    expect(cap.body.payment).toMatchObject({ status: 'succeeded', currency: 'USD' });

    const cancel = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: REASON }).expect(200);
    expect(cancel.body.refunds[0]).toMatchObject({ method: 'paypal', currency: 'USD', amountMinor: 2500 });
    expect(ctx.paypal.isRefunded(cap.body.payment.transactionId)).toBe(true);
    expect(ctx.notifier.sent[0].body).toContain('25.00 $');
  });

  it('the database rejects a payment or refund in a currency other than the order currency', async () => {
    const { order } = await pendingOrder(ctx, 1000, 1, 'USD');
    await expect(
      ctx.pool.query(
        `INSERT INTO payments (order_id, method, amount_minor, currency, status, card_last4, transaction_id)
         VALUES ($1, 'card', 1000, 'RUB', 'succeeded', '4242', 'tx')`,
        [order.id],
      ),
    ).rejects.toThrow(/payments_order_currency_fkey/);
  });

  it('stub gateways refuse a refund in another currency than the charge', async () => {
    const charge = await ctx.cardGateway.charge({
      orderId: 1,
      amountMinor: 100,
      currency: 'USD',
      card: { number: '4242424242424242', expMonth: 12, expYear: 2099, cvc: '123' },
    });
    if (charge.status !== 'succeeded') throw new Error('charge failed');
    const refund = await ctx.cardGateway.refund({
      transactionId: charge.transactionId,
      amountMinor: 100,
      currency: 'RUB',
      reason: 'test',
      idempotencyKey: 'k1',
    });
    expect(refund).toEqual({ status: 'failed', reason: 'currency_mismatch' });
  });
});

describe('money helpers', () => {
  it('formats minor units per currency', () => {
    expect(minorToDecimal(2599, 'USD')).toBe('25.99');
    expect(minorToDecimal(7, 'EUR')).toBe('0.07');
    expect(formatMoney(3000, 'RUB')).toBe('30.00 ₽');
    expect(formatMoney(1999, 'EUR')).toBe('19.99 €');
  });
});
