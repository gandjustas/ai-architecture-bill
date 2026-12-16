import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PayPalGateway } from '../src/payments/application/ports';
import { StubPayPalGateway } from '../src/payments/infrastructure/stub-paypal-gateway';
import { TestEnv, VALID_CARD } from './helpers/harness';

/** Wraps the stub and remembers how the PayPal API was called. */
class RecordingPayPal implements PayPalGateway {
  readonly calls: string[] = [];
  readonly amounts: number[] = [];
  readonly currencies: string[] = [];
  private readonly inner = new StubPayPalGateway();

  async createOrder(request: Parameters<PayPalGateway['createOrder']>[0]) {
    this.calls.push('createOrder');
    this.amounts.push(request.amountKopecks);
    this.currencies.push(request.currency);
    return this.inner.createOrder(request);
  }

  async capture(request: { paypalOrderId: string; payerEmail: string }) {
    this.calls.push('capture');
    return this.inner.capture(request);
  }

  async refundCapture(request: Parameters<PayPalGateway['refundCapture']>[0]) {
    this.calls.push('refundCapture');
    return this.inner.refundCapture(request);
  }
}

describe('payment with PayPal', () => {
  const paypal = new RecordingPayPal();
  let env: TestEnv;
  beforeAll(async () => {
    env = await TestEnv.start({ paypalGateway: paypal });
  });
  afterAll(() => env.stop());
  beforeEach(async () => {
    await env.reset();
    paypal.calls.length = 0;
    paypal.amounts.length = 0;
  });

  async function setup() {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock: 10, priceKopecks: 12345 });
    const order = await env.placeOrder(customer, product.id, 2);
    return { customer, product, order };
  }

  it('pays an order through PayPal and marks it paid', async () => {
    const { customer, order } = await setup();
    const reply = await env.payWithPayPal(customer, order.id);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      id: order.id,
      status: 'paid',
      paymentMethod: 'paypal',
      totalKopecks: 24690,
    });
    expect((await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body.status).toBe('paid');
  });

  it('uses the PayPal flow (create order, then capture) with the order total', async () => {
    const { customer, order } = await setup();
    await env.payWithPayPal(customer, order.id);
    expect(paypal.calls).toEqual(['createOrder', 'capture']);
    expect(paypal.amounts).toEqual([24690]);
  });

  it('records the PayPal payment without any card data', async () => {
    const { customer, order } = await setup();
    await env.payWithPayPal(customer, order.id, 'Buyer@PayPal.test');
    const { rows } = await env.application.pool.query('SELECT * FROM payments');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      order_id: order.id,
      method: 'paypal',
      status: 'approved',
      amount_kopecks: 24690,
      payer_email: 'buyer@paypal.test',
      card_last4: null,
    });
    expect(rows[0].external_reference).toEqual(expect.stringContaining('PAYPAL-'));
  });

  it('keeps the order unpaid when PayPal declines, and allows paying with a card afterwards', async () => {
    const { customer, order } = await setup();
    const declined = await env.payWithPayPal(customer, order.id, 'declined.buyer@paypal.test');
    expect(declined.status).toBe(402);
    expect(declined.body.error.code).toBe('payment_declined');
    expect(declined.body.paymentMethod).toBe('paypal');
    expect(declined.body.order.status).toBe('pending');

    const attempts = await env.application.pool.query('SELECT method, status FROM payments');
    expect(attempts.rows).toEqual([{ method: 'paypal', status: 'declined' }]);

    const withCard = await env.pay(customer, order.id);
    expect(withCard.status).toBe(200);
    expect(withCard.body.paymentMethod).toBe('card');
  });

  it('lets the customer choose the method per order', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock: 10 });
    const first = await env.placeOrder(customer, product.id);
    const second = await env.placeOrder(customer, product.id);
    expect((await env.payWithPayPal(customer, first.id)).body.paymentMethod).toBe('paypal');
    expect((await env.pay(customer, second.id)).body.paymentMethod).toBe('card');
    const { rows } = await env.application.pool.query('SELECT method FROM payments ORDER BY method');
    expect(rows.map((r) => r.method)).toEqual(['card', 'paypal']);
  });

  it('accepts an explicit "card" method as well as the legacy card-only body', async () => {
    const { customer, order } = await setup();
    const reply = await env.call('POST', `/orders/${order.id}/pay`, {
      token: customer.token,
      body: { method: 'card', card: VALID_CARD },
    });
    expect(reply.status).toBe(200);
    expect(reply.body.paymentMethod).toBe('card');
  });

  it.each([
    ['missing paypal data', { method: 'paypal' }],
    ['bad email', { method: 'paypal', paypal: { email: 'not-an-email' } }],
    ['non-string email', { method: 'paypal', paypal: { email: 42 } }],
    ['unknown method', { method: 'bitcoin' }],
    ['card method without card', { method: 'card' }],
  ])('rejects invalid payment data without touching the order: %s', async (_name, body) => {
    const { customer, order } = await setup();
    const reply = await env.call('POST', `/orders/${order.id}/pay`, { token: customer.token, body });
    expect(reply.status).toBe(400);
    expect(paypal.calls).toEqual([]);
    expect((await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body.status).toBe('pending');
  });

  it('refuses to pay an already paid order with another method', async () => {
    const { customer, order } = await setup();
    expect((await env.payWithPayPal(customer, order.id)).status).toBe(200);
    expect((await env.pay(customer, order.id)).status).toBe(409);
    expect((await env.payWithPayPal(customer, order.id)).status).toBe(409);
    const { rows } = await env.application.pool.query("SELECT * FROM payments WHERE status = 'approved'");
    expect(rows).toHaveLength(1);
  });

  it('charges once when a card and a PayPal payment race for the same order', async () => {
    const { customer, order } = await setup();
    const replies = await Promise.all([
      env.pay(customer, order.id),
      env.payWithPayPal(customer, order.id),
      env.payWithPayPal(customer, order.id),
    ]);
    expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
    const { rows } = await env.application.pool.query("SELECT * FROM payments WHERE status = 'approved'");
    expect(rows).toHaveLength(1);
  });

  it('does not allow paying a cancelled order via PayPal, and only the owner may pay', async () => {
    const { customer, order } = await setup();
    const stranger = await env.registerCustomer();
    expect((await env.payWithPayPal(stranger, order.id)).status).toBe(404);
    await env.cancel(customer, order.id);
    const reply = await env.payWithPayPal(customer, order.id);
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('order_cancelled');
    expect(paypal.calls).toEqual([]);
  });
});
