import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MIN_PAYMENT_MINOR, meetsMinimumPayment } from '../src/services/payment-policy';
import { TestContext, bearer, card, pendingOrder, resetData, setupTestContext, stockOf } from './helpers';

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
});

const payByCard = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'card', card: card() });
const startPayPal = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'paypal' });

describe('minimum order amount for payment', () => {
  it('thresholds: 100 RUB, 2 USD, 2 EUR', () => {
    expect(MIN_PAYMENT_MINOR).toEqual({ RUB: 10000, USD: 200, EUR: 200 });
    expect(meetsMinimumPayment(9999, 'RUB')).toBe(false);
    expect(meetsMinimumPayment(10000, 'RUB')).toBe(true);
    expect(meetsMinimumPayment(199, 'USD')).toBe(false);
    expect(meetsMinimumPayment(200, 'EUR')).toBe(true);
  });

  it.each([
    ['RUB', 9999],
    ['USD', 199],
    ['EUR', 199],
  ])('refuses a card payment of an order below the minimum (%s %i)', async (currency, total) => {
    const { customer, order } = await pendingOrder(ctx, total, 1, currency);
    const res = await payByCard(order.id, customer.token).expect(422);
    expect(res.body.error).toMatchObject({
      code: 'amount_below_minimum',
      details: { totalMinor: total, minimumMinor: MIN_PAYMENT_MINOR[currency as 'RUB'], currency },
    });

    // Nothing was charged or recorded; the order is still pending.
    const after = (await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200)).body.order;
    expect(after.status).toBe('pending');
    expect(after.payments).toEqual([]);
  });

  it.each([
    ['RUB', 10000],
    ['USD', 200],
    ['EUR', 200],
  ])('accepts a payment of exactly the minimum (%s %i)', async (currency, total) => {
    const { customer, order } = await pendingOrder(ctx, total, 1, currency);
    const res = await payByCard(order.id, customer.token).expect(200);
    expect(res.body.order.status).toBe('paid');
  });

  it('the total of the whole order counts, not the item price', async () => {
    // 3 × 40 RUB = 120 RUB
    const { customer, order } = await pendingOrder(ctx, 4000, 3);
    await payByCard(order.id, customer.token).expect(200);
  });

  it('applies to PayPal as well: no PayPal checkout is created', async () => {
    const { customer, order } = await pendingOrder(ctx, 150, 1, 'USD');
    const res = await startPayPal(order.id, customer.token).expect(422);
    expect(res.body.error.code).toBe('amount_below_minimum');
    const after = (await request(ctx.app).get(`/orders/${order.id}`).set(bearer(customer.token)).expect(200)).body.order;
    expect(after.payments).toEqual([]);
  });

  it('an order below the minimum can still be placed and cancelled, returning stock', async () => {
    const { customer, order, product } = await pendingOrder(ctx, 5000, 1);
    expect(order.totalMinor).toBe(5000);
    expect(await stockOf(ctx.app, product.id)).toBe(9);
    await payByCard(order.id, customer.token).expect(422);
    await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: REASON }).expect(200);
    expect(await stockOf(ctx.app, product.id)).toBe(10);
  });
});
