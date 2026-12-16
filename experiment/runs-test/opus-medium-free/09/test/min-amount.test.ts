import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIN_PAYMENT_AMOUNT } from '../src/currency';
import { StubPaymentGateway } from '../src/payment';
import { StubPayPalClient } from '../src/paypal';
import { bearer, createProduct, loginAdmin, PUBLIC_BASE_URL, registerCustomer, setupTestApp, VALID_CARD, ADDRESS } from './helpers';

const cardGateway = new StubPaymentGateway();
const paypal = new StubPayPalClient(PUBLIC_BASE_URL);
const ctx = setupTestApp({ paymentGateway: cardGateway, paypalClient: paypal });

afterEach(() => {
  vi.restoreAllMocks();
});

async function orderOf(currency: string, priceKopecks: number, quantity = 1) {
  const admin = await loginAdmin(ctx);
  const product = await createProduct(ctx, admin.token, { priceKopecks, stock: 10, currency });
  const buyer = await registerCustomer(ctx);
  await request(ctx.app).post('/cart/items').set(bearer(buyer.token)).send({ productId: product.id, quantity });
  const res = await request(ctx.app).post('/orders').set(bearer(buyer.token)).send({ shippingAddress: ADDRESS });
  expect(res.status).toBe(201);
  return { buyer, order: res.body.order as { id: number; totalKopecks: number } };
}

const payCard = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send(VALID_CARD);
const payPayPal = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'paypal' });

describe('minimum payable amount', () => {
  it('is 100 RUB, 2 USD, 2 EUR', () => {
    expect(MIN_PAYMENT_AMOUNT).toEqual({ RUB: 10000, USD: 200, EUR: 200 });
  });

  it.each([
    ['RUB', 9999],
    ['USD', 199],
    ['EUR', 199],
  ])('rejects a %s order of %i minor units for card payment without charging', async (currency, amount) => {
    const { buyer, order } = await orderOf(currency, amount);
    const spy = vi.spyOn(cardGateway, 'charge');
    const res = await payCard(order.id, buyer.token);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('amount_below_minimum');
    expect(spy).not.toHaveBeenCalled();
    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(buyer.token));
    expect(after.body.order.status).toBe('pending');
    const { rows } = await ctx.pool.query('SELECT count(*)::int AS n FROM payments');
    expect(rows[0].n).toBe(0);
  });

  it.each([
    ['RUB', 10000],
    ['USD', 200],
    ['EUR', 200],
  ])('accepts a %s order of exactly the minimum (%i)', async (currency, amount) => {
    const { buyer, order } = await orderOf(currency, amount);
    const res = await payCard(order.id, buyer.token);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
  });

  it('uses the order total, not the unit price', async () => {
    // 3 × 40 ₽ = 120 ₽ ≥ 100 ₽
    const { buyer, order } = await orderOf('RUB', 4000, 3);
    expect(order.totalKopecks).toBe(12000);
    expect((await payCard(order.id, buyer.token)).status).toBe(200);
  });

  it('applies to PayPal too: no PayPal order is created', async () => {
    const { buyer, order } = await orderOf('EUR', 150);
    const spy = vi.spyOn(paypal, 'createOrder');
    const res = await payPayPal(order.id, buyer.token);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('amount_below_minimum');
    expect(res.body.error.message).toContain('2.00 €');
    expect(spy).not.toHaveBeenCalled();
  });

  it('a small order can still be cancelled', async () => {
    const { buyer, order } = await orderOf('RUB', 500);
    const res = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(buyer.token)).send({ reason: 'Changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
  });

  it('checks ownership and status before the amount', async () => {
    const { buyer, order } = await orderOf('RUB', 500);
    const other = await registerCustomer(ctx);
    expect((await payCard(order.id, other.token)).status).toBe(404);
    await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(buyer.token)).send({ reason: 'Changed my mind' });
    expect((await payCard(order.id, buyer.token)).status).toBe(409);
  });
});
