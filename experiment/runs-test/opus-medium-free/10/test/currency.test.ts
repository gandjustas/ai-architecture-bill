import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatMoney } from '../src/currency';
import { StubPaymentGateway } from '../src/payment';
import { StubPayPalClient } from '../src/paypal';
import {
  bearer,
  createProduct,
  loginAdmin,
  PUBLIC_BASE_URL,
  registerCustomer,
  setupTestApp,
  stockOf,
  VALID_CARD, ADDRESS } from './helpers';

const cardGateway = new StubPaymentGateway();
const paypal = new StubPayPalClient(PUBLIC_BASE_URL);
const ctx = setupTestApp({ paymentGateway: cardGateway, paypalClient: paypal });

afterEach(() => {
  vi.restoreAllMocks();
});

const addToCart = (token: string, productId: number, quantity = 1) =>
  request(ctx.app).post('/cart/items').set(bearer(token)).send({ productId, quantity });

async function orderIn(currency: string, priceKopecks = 1999, quantity = 2) {
  const admin = await loginAdmin(ctx);
  const product = await createProduct(ctx, admin.token, { priceKopecks, stock: 10, currency });
  const buyer = await registerCustomer(ctx);
  await addToCart(buyer.token, product.id, quantity);
  const res = await request(ctx.app).post('/orders').set(bearer(buyer.token)).send({ shippingAddress: ADDRESS });
  expect(res.status).toBe(201);
  return { admin, buyer, product, order: res.body.order };
}

async function payPayPal(orderId: number, token: string) {
  const { paypalOrderId, approveUrl } = (
    await request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'paypal' })
  ).body.payment;
  await request(ctx.app).get(approveUrl.replace(PUBLIC_BASE_URL, ''));
  return request(ctx.app).post(`/orders/${orderId}/pay/paypal/capture`).set(bearer(token)).send({ paypalOrderId });
}

describe('product currency', () => {
  it('products carry a currency; RUB is the default', async () => {
    const admin = await loginAdmin(ctx);
    const rub = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 1 });
    const usd = await createProduct(ctx, admin.token, { priceKopecks: 250, stock: 1, currency: 'USD' });
    const eur = await createProduct(ctx, admin.token, { priceKopecks: 300, stock: 1, currency: 'EUR' });
    expect([rub.currency, usd.currency, eur.currency]).toEqual(['RUB', 'USD', 'EUR']);

    const list = await request(ctx.app).get('/products');
    expect(list.body.products.map((p: { currency: string }) => p.currency)).toEqual(['RUB', 'USD', 'EUR']);
    const one = await request(ctx.app).get(`/products/${usd.id}`);
    expect(one.body.product).toMatchObject({ priceKopecks: 250, currency: 'USD' });
  });

  it('rejects unsupported currencies', async () => {
    const admin = await loginAdmin(ctx);
    const send = (currency: unknown) =>
      request(ctx.app).post('/products').set(bearer(admin.token)).send({ name: 'X', priceKopecks: 1, stock: 1, currency });
    expect((await send('GBP')).status).toBe(400);
    expect((await send('usd')).status).toBe(400);
    expect((await send(840)).status).toBe(400);

    const p = await createProduct(ctx, admin.token, { priceKopecks: 1, stock: 1 });
    const patch = await request(ctx.app).patch(`/products/${p.id}`).set(bearer(admin.token)).send({ currency: 'JPY' });
    expect(patch.status).toBe(400);
  });

  it('admin can change a product currency', async () => {
    const admin = await loginAdmin(ctx);
    const p = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 1 });
    const res = await request(ctx.app).patch(`/products/${p.id}`).set(bearer(admin.token)).send({ currency: 'EUR', priceKopecks: 5 });
    expect(res.body.product).toMatchObject({ currency: 'EUR', priceKopecks: 5 });
  });
});

describe('one currency per cart and order', () => {
  it('cart reports its currency', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 150, stock: 5, currency: 'USD' });
    const b = await createProduct(ctx, admin.token, { priceKopecks: 50, stock: 5, currency: 'USD' });
    const buyer = await registerCustomer(ctx);
    await addToCart(buyer.token, a.id, 2);
    const res = await addToCart(buyer.token, b.id, 1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ currency: 'USD', totalKopecks: 350 });
    expect(res.body.items.every((i: { currency: string }) => i.currency === 'USD')).toBe(true);
  });

  it('cannot add a product in another currency to the cart', async () => {
    const admin = await loginAdmin(ctx);
    const rub = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5, currency: 'RUB' });
    const usd = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5, currency: 'USD' });
    const buyer = await registerCustomer(ctx);
    await addToCart(buyer.token, rub.id);

    const res = await addToCart(buyer.token, usd.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('currency_mismatch');
    const put = await request(ctx.app).put(`/cart/items/${usd.id}`).set(bearer(buyer.token)).send({ quantity: 1 });
    expect(put.status).toBe(409);

    const cart = await request(ctx.app).get('/cart').set(bearer(buyer.token));
    expect(cart.body.items).toHaveLength(1);
    expect(cart.body.currency).toBe('RUB');

    // After emptying the cart, another currency is fine.
    await request(ctx.app).delete('/cart').set(bearer(buyer.token));
    expect((await addToCart(buyer.token, usd.id)).status).toBe(200);
  });

  it('concurrent adds in different currencies cannot both succeed', async () => {
    const admin = await loginAdmin(ctx);
    const rub = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5, currency: 'RUB' });
    const eur = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5, currency: 'EUR' });
    const buyer = await registerCustomer(ctx);
    const results = await Promise.all([addToCart(buyer.token, rub.id), addToCart(buyer.token, eur.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('checkout rejects a cart that became mixed after a product currency change', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5, currency: 'RUB' });
    const b = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 5, currency: 'RUB' });
    const buyer = await registerCustomer(ctx);
    await addToCart(buyer.token, a.id);
    await addToCart(buyer.token, b.id);
    await request(ctx.app).patch(`/products/${b.id}`).set(bearer(admin.token)).send({ currency: 'USD' });

    const res = await request(ctx.app).post('/orders').set(bearer(buyer.token)).send({ shippingAddress: ADDRESS });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('currency_mismatch');
    expect(await stockOf(ctx, a.id)).toBe(5);
    expect(await stockOf(ctx, b.id)).toBe(5);
    expect((await request(ctx.app).get('/orders').set(bearer(buyer.token))).body.orders).toHaveLength(0);
  });

  it('the order takes the currency of its products', async () => {
    const { order } = await orderIn('EUR', 1999, 2);
    expect(order).toMatchObject({ currency: 'EUR', totalKopecks: 3998 });
  });
});

describe('payment and refund in the order currency', () => {
  it('card: charge and refund use the order currency', async () => {
    const { buyer, order } = await orderIn('USD', 1250, 2);
    const chargeSpy = vi.spyOn(cardGateway, 'charge');
    const refundSpy = vi.spyOn(cardGateway, 'refund');

    const pay = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send(VALID_CARD);
    expect(pay.status).toBe(200);
    expect(chargeSpy.mock.calls[0][0]).toMatchObject({ amountKopecks: 2500, currency: 'USD' });
    const payment = (await ctx.pool.query('SELECT * FROM payments WHERE order_id = $1', [order.id])).rows[0];
    expect(payment).toMatchObject({ currency: 'USD', amount_kopecks: 2500 });

    const cancel = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(buyer.token)).send({ reason: 'Changed my mind' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.refunds).toMatchObject([{ method: 'card', amountKopecks: 2500, currency: 'USD' }]);
    expect(refundSpy.mock.calls[0][0]).toMatchObject({ amountKopecks: 2500, currency: 'USD' });
    const refund = (await ctx.pool.query('SELECT * FROM refunds WHERE order_id = $1', [order.id])).rows[0];
    expect(refund).toMatchObject({ currency: 'USD', status: 'succeeded' });

    expect(ctx.notifier.sent[0].body).toContain(formatMoney(2500, 'USD'));
    expect(ctx.notifier.sent[0].data).toMatchObject({ currency: 'USD', refunds: [{ currency: 'USD' }] });
  });

  it('PayPal: order created, captured and refunded in the order currency', async () => {
    const { buyer, order } = await orderIn('EUR', 1050, 3);
    const createSpy = vi.spyOn(paypal, 'createOrder');
    const refundSpy = vi.spyOn(paypal, 'refundCapture');

    const cap = await payPayPal(order.id, buyer.token);
    expect(cap.status).toBe(200);
    expect(createSpy.mock.calls[0][0].purchase_units[0].amount).toEqual({ currency_code: 'EUR', value: '31.50' });
    const payment = (await ctx.pool.query('SELECT * FROM payments WHERE order_id = $1', [order.id])).rows[0];
    expect(payment).toMatchObject({ method: 'paypal', currency: 'EUR', amount_kopecks: 3150 });

    const cancel = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(buyer.token)).send({ reason: 'Changed my mind' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.refunds).toMatchObject([{ method: 'paypal', currency: 'EUR', amountKopecks: 3150 }]);
    expect(refundSpy.mock.calls[0][1].amount).toEqual({ currency_code: 'EUR', value: '31.50' });
  });

  it('a PayPal capture in a different currency is rejected', async () => {
    const { buyer, order } = await orderIn('USD', 500, 1);
    const real = paypal.captureOrder.bind(paypal);
    vi.spyOn(paypal, 'captureOrder').mockImplementationOnce(async (id, key) => {
      const r = await real(id, key);
      r.purchase_units[0].payments.captures[0].amount = { currency_code: 'EUR', value: '5.00' };
      return r;
    });
    const res = await payPayPal(order.id, buyer.token);
    expect(res.status).toBe(502);
    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(buyer.token));
    expect(after.body.order.status).toBe('pending');
  });

  it('RUB orders keep working as before', async () => {
    const { buyer, order } = await orderIn('RUB', 10000, 1);
    expect(order.currency).toBe('RUB');
    const pay = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send(VALID_CARD);
    expect(pay.body.order).toMatchObject({ status: 'paid', currency: 'RUB' });
  });
});

describe('stub providers enforce currency', () => {
  it('card stub refuses a refund in another currency', async () => {
    const gw = new StubPaymentGateway();
    const card = { number: '4242424242424242', expMonth: 1, expYear: 2099, cvc: '123' };
    const charge = await gw.charge({ amountKopecks: 1000, currency: 'EUR', card, description: 'x' });
    if (!charge.success) throw new Error('charge failed');
    const res = await gw.refund({ transactionId: charge.transactionId, amountKopecks: 1000, currency: 'USD', reason: 'test', idempotencyKey: 'k' });
    expect(res.success).toBe(false);
  });

  it('PayPal stub refuses a refund in another currency', async () => {
    const pp = new StubPayPalClient();
    const o = await pp.createOrder(
      { intent: 'CAPTURE', purchase_units: [{ reference_id: '1', amount: { currency_code: 'USD', value: '10.00' } }] },
      'a',
    );
    pp.approve(o.id);
    const cap = await pp.captureOrder(o.id, 'b');
    const id = cap.purchase_units[0].payments.captures[0].id;
    await expect(pp.refundCapture(id, { amount: { currency_code: 'EUR', value: '10.00' } }, 'c')).rejects.toMatchObject({
      issue: 'CURRENCY_MISMATCH',
    });
  });

  it('formats money per currency', () => {
    expect(formatMoney(4500, 'RUB')).toBe('45.00 ₽');
    expect(formatMoney(1205, 'USD')).toBe('12.05 $');
    expect(formatMoney(7, 'EUR')).toBe('0.07 €');
  });
});
