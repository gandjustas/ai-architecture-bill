import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestEnv } from './helpers/harness';
import { RecordingCardProcessor, RecordingPayPalGateway } from './helpers/recorders';

describe('minimum payable amount: 100 RUB, 2 USD, 2 EUR', () => {
  const card = new RecordingCardProcessor();
  const paypal = new RecordingPayPalGateway();
  let env: TestEnv;

  beforeAll(async () => {
    env = await TestEnv.start({ cardProcessor: card, paypalGateway: paypal });
  });
  afterAll(() => env.stop());
  beforeEach(async () => {
    await env.reset();
    card.authorizations.length = 0;
    paypal.currencies.length = 0;
  });

  const paymentRows = async () => (await env.application.pool.query('SELECT * FROM payments')).rows;

  async function orderOf(priceKopecks: number, currency: string, quantity = 1) {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const product = await env.createProduct(admin, { priceKopecks, currency, stock: 50 });
    const order = await env.placeOrder(customer, product.id, quantity);
    return { customer, product, order };
  }

  it.each([
    ['RUB', 10000],
    ['USD', 200],
    ['EUR', 200],
  ])('lets an order of exactly the minimum in %s be paid', async (currency, minimum) => {
    const { customer, order } = await orderOf(minimum, currency);
    const reply = await env.pay(customer, order.id);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ status: 'paid', currency, totalKopecks: minimum });
  });

  it.each([
    ['RUB', 9999],
    ['USD', 199],
    ['EUR', 199],
    ['RUB', 100],
  ])('refuses to pay an order of %s %i minor units', async (currency, amount) => {
    const { customer, order } = await orderOf(amount, currency);
    const reply = await env.pay(customer, order.id);

    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('order_below_minimum');
    expect(reply.body.error.message).toContain(currency);
    // nothing was charged or recorded, the order is untouched
    expect(card.authorizations).toEqual([]);
    expect(await paymentRows()).toEqual([]);
    const fetched = await env.call('GET', `/orders/${order.id}`, { token: customer.token });
    expect(fetched.body).toMatchObject({ status: 'pending', paidAt: null });
  });

  it('refuses PayPal payments below the minimum as well, without calling PayPal', async () => {
    const { customer, order } = await orderOf(199, 'EUR');
    const reply = await env.payWithPayPal(customer, order.id);
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('order_below_minimum');
    expect(paypal.currencies).toEqual([]);
    expect(await paymentRows()).toEqual([]);
  });

  it('judges the order total, not single items', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const cheap = await env.createProduct(admin, { priceKopecks: 3000, stock: 50 });
    const other = await env.createProduct(admin, { priceKopecks: 2500, stock: 50 });

    await env.addToCart(customer, cheap.id, 1);
    await env.addToCart(customer, other.id, 1);
    const small = (await env.checkout(customer)).body; // 55.00 RUB
    expect((await env.pay(customer, small.id)).status).toBe(409);

    await env.addToCart(customer, cheap.id, 2);
    await env.addToCart(customer, other.id, 2);
    const big = (await env.checkout(customer)).body; // 110.00 RUB
    expect(big.totalKopecks).toBe(11000);
    expect((await env.pay(customer, big.id)).status).toBe(200);
  });

  it('still lets a too-small order be placed and cancelled, with stock returned and no refund', async () => {
    const { customer, product, order } = await orderOf(150, 'RUB', 2);
    expect(await env.stockOf(product.id)).toBe(48);
    const cancelled = await env.cancel(customer, order.id);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ status: 'cancelled', refundId: null });
    expect(await env.stockOf(product.id)).toBe(50);
  });

  it('reports the status first when a too-small order is already cancelled', async () => {
    const { customer, order } = await orderOf(150, 'RUB');
    await env.cancel(customer, order.id);
    const reply = await env.pay(customer, order.id);
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('order_cancelled');
  });

  it('is checked before the card data, so a bad card on a small order is still a business error', async () => {
    const { customer, order } = await orderOf(100, 'RUB');
    const reply = await env.pay(customer, order.id, { number: '1', expMonth: 1, expYear: 2099, cvc: '1' });
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('order_below_minimum');
  });
});
