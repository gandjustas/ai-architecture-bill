import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DECLINED_CARD, TestEnv, VALID_CARD } from './helpers/harness';

describe('order payment', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await TestEnv.start();
  });
  afterAll(() => env.stop());
  beforeEach(() => env.reset());

  async function setup(stock = 10, priceKopecks = 5000) {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock, priceKopecks });
    const order = await env.placeOrder(customer, product.id, 2);
    return { admin, customer, product, order };
  }

  it('pays a pending order with a card and marks it paid', async () => {
    const { customer, order } = await setup();
    const reply = await env.pay(customer, order.id);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ id: order.id, status: 'paid', totalKopecks: 10000 });
    expect(reply.body.paidAt).toEqual(expect.any(String));
    expect(reply.body.paymentId).toEqual(expect.any(String));

    const fetched = await env.call('GET', `/orders/${order.id}`, { token: customer.token });
    expect(fetched.body.status).toBe('paid');
  });

  it('records the payment for the order amount and never stores the full card number', async () => {
    const { customer, order } = await setup();
    await env.pay(customer, order.id);
    const { rows } = await env.application.pool.query('SELECT * FROM payments');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ order_id: order.id, amount_kopecks: 10000, status: 'approved', card_last4: '4242' });
    expect(JSON.stringify(rows)).not.toContain(VALID_CARD.number);
    expect(JSON.stringify(rows)).not.toContain('"123"');
  });

  it('keeps the order unpaid when the gateway declines the card, and allows a retry', async () => {
    const { customer, order, product } = await setup();
    const declined = await env.pay(customer, order.id, DECLINED_CARD);
    expect(declined.status).toBe(402);
    expect(declined.body.error.code).toBe('payment_declined');
    expect(declined.body.order.status).toBe('pending');

    const fetched = await env.call('GET', `/orders/${order.id}`, { token: customer.token });
    expect(fetched.body.status).toBe('pending');
    expect(await env.stockOf(product.id)).toBe(8); // goods stay reserved for the unpaid order

    const attempts = await env.application.pool.query('SELECT status FROM payments ORDER BY created_at');
    expect(attempts.rows.map((r) => r.status)).toEqual(['declined']);

    const retry = await env.pay(customer, order.id);
    expect(retry.status).toBe(200);
    expect(retry.body.status).toBe('paid');
  });

  it.each([
    ['bad number', { ...VALID_CARD, number: '1234567890123456' }],
    ['short number', { ...VALID_CARD, number: '4242' }],
    ['expired card', { ...VALID_CARD, expYear: 2020 }],
    ['bad month', { ...VALID_CARD, expMonth: 13 }],
    ['bad cvc', { ...VALID_CARD, cvc: 'abc' }],
    ['no card', null],
  ])('rejects invalid card data: %s', async (_name, card) => {
    const { customer, order } = await setup();
    const reply = await env.pay(customer, order.id, card);
    expect(reply.status).toBe(400);
    const fetched = await env.call('GET', `/orders/${order.id}`, { token: customer.token });
    expect(fetched.body.status).toBe('pending');
  });

  it('refuses to pay an already paid order twice', async () => {
    const { customer, order } = await setup();
    expect((await env.pay(customer, order.id)).status).toBe(200);
    const again = await env.pay(customer, order.id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('order_already_paid');
    const { rows } = await env.application.pool.query("SELECT * FROM payments WHERE status = 'approved'");
    expect(rows).toHaveLength(1);
  });

  it('charges only once when the same order is paid concurrently', async () => {
    const { customer, order } = await setup();
    const replies = await Promise.all([1, 2, 3, 4].map(() => env.pay(customer, order.id)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
    expect(replies.filter((r) => r.status === 409)).toHaveLength(3);
    const { rows } = await env.application.pool.query("SELECT * FROM payments WHERE status = 'approved'");
    expect(rows).toHaveLength(1);
  });

  it('does not let another customer pay for the order', async () => {
    const { order } = await setup();
    const stranger = await env.registerCustomer();
    expect((await env.pay(stranger, order.id)).status).toBe(404);
  });

  it('does not let an administrator pay for an order', async () => {
    const { admin, order } = await setup();
    expect((await env.pay(admin, order.id)).status).toBe(403);
  });

  it('returns 404 for unknown orders and requires authentication', async () => {
    const customer = await env.registerCustomer();
    expect((await env.pay(customer, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await env.pay(customer, 'nope')).status).toBe(404);
    const anonymous = await env.call('POST', '/orders/00000000-0000-4000-8000-000000000000/pay', {
      body: { card: VALID_CARD },
    });
    expect(anonymous.status).toBe(401);
  });
});
