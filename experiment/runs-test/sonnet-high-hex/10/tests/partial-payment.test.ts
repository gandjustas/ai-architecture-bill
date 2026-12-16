import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ADDRESS as ADDRESS } from './helpers/fixtures';
import { Order } from '../src/orders/domain/order';
import { DomainError } from '../src/shared/kernel/errors';
import { TestEnv } from './helpers/harness';
import { RecordingCardProcessor, RecordingNotificationSender, RecordingPayPalGateway } from './helpers/recorders';

const NOW = new Date('2026-06-15T12:00:00Z');
const LATER = new Date('2026-06-15T13:00:00Z');
const DECLINED_CARD = { number: '4000000000000002', expMonth: 12, expYear: 2099, cvc: '123' };

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return 'no_error';
}

describe('paying an order in parts (domain)', () => {
  const place = (unitPriceKopecks = 100000) =>
    Order.place({
      id: 'o',
      userId: 'u',
      items: [{ productId: 'p', productName: 'Pen', unitPriceKopecks, currency: 'RUB', quantity: 1 }],
      now: NOW,
      deliveryAddress: ADDRESS,
    });

  it('stays pending until the payments cover the total, then becomes paid', () => {
    const order = place();
    order.registerPayment(40000, NOW);
    expect(order).toMatchObject({ status: 'pending', paidKopecks: 40000, remainingKopecks: 60000, paidAt: null });
    order.registerPayment(35000, NOW);
    expect(order).toMatchObject({ status: 'pending', paidKopecks: 75000, remainingKopecks: 25000 });
    order.registerPayment(25000, LATER);
    expect(order).toMatchObject({ status: 'paid', paidKopecks: 100000, remainingKopecks: 0 });
    expect(order.paidAt).toEqual(LATER);
  });

  it('refuses overpayment, also by one minor unit, and changes nothing', () => {
    const order = place();
    order.registerPayment(99999, NOW);
    expect(codeOf(() => order.registerPayment(2, NOW))).toBe('overpayment');
    expect(codeOf(() => order.resolvePaymentAmount(2))).toBe('overpayment');
    expect(order).toMatchObject({ status: 'pending', paidKopecks: 99999 });
    order.registerPayment(1, NOW);
    expect(order.status).toBe('paid');
    expect(codeOf(() => order.registerPayment(1, NOW))).toBe('order_already_paid');
  });

  it('takes whatever is left when no amount is asked, and checks asked amounts', () => {
    const order = place();
    order.registerPayment(30000, NOW);
    expect(order.resolvePaymentAmount()).toBe(70000);
    expect(order.resolvePaymentAmount(null)).toBe(70000);
    expect(order.resolvePaymentAmount(10)).toBe(10);
    for (const bad of [0, -1, 1.5, '100', true, NaN, {}, Number.MAX_SAFE_INTEGER + 2]) {
      expect(codeOf(() => order.resolvePaymentAmount(bad))).toBe('invalid_amount');
    }
  });

  it('markPaid pays the rest', () => {
    const order = place();
    order.registerPayment(30000, NOW);
    order.markPaid(LATER);
    expect(order).toMatchObject({ status: 'paid', paidKopecks: 100000 });
  });

  it('the minimum amount rule is about the order, not about each part', () => {
    const small = place(5000);
    expect(codeOf(() => small.registerPayment(1000, NOW))).toBe('order_below_minimum');
    const ok = place(20000);
    expect(() => ok.registerPayment(100, NOW)).not.toThrow();
  });

  it('needs a refund as soon as something was paid, and cannot be cancelled without one', () => {
    const order = place();
    expect(order.needsRefund()).toBe(false);
    order.registerPayment(30000, NOW);
    expect(order.needsRefund()).toBe(true);
    expect(codeOf(() => order.cancel(NOW, 'no'))).toBe('refund_required');
    expect(codeOf(() => order.cancel(NOW, 'no', { refundedKopecks: 20000, refundIds: ['r1'] }))).toBe('refund_required');
    order.cancel(NOW, 'no', { refundedKopecks: 30000, refundIds: ['r1', 'r2'] });
    expect(order).toMatchObject({ status: 'cancelled', refundIds: ['r1', 'r2'], paidKopecks: 30000 });
  });

  it('a partly paid order cannot be delivered', () => {
    const order = place();
    order.registerPayment(30000, NOW);
    expect(codeOf(() => order.markDelivered(NOW))).toBe('order_not_paid');
  });
});

describe('paying an order in parts (HTTP)', () => {
  const card = new RecordingCardProcessor();
  const paypal = new RecordingPayPalGateway();
  const mailer = new RecordingNotificationSender();
  let env: TestEnv;

  beforeAll(async () => {
    env = await TestEnv.start({ cardProcessor: card, paypalGateway: paypal, notificationSender: mailer });
  });
  afterAll(() => env.stop());
  beforeEach(async () => {
    await env.reset();
    card.refunds.length = 0;
    card.authorizations.length = 0;
    card.refundsFail = false;
    paypal.refunds.length = 0;
    paypal.currencies.length = 0;
    paypal.refundsFail = false;
    mailer.sent.length = 0;
  });

  /** An order of exactly 1000.00 (100000 minor units) unless told otherwise. */
  async function setup(priceKopecks = 100000, currency?: string) {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock: 10, priceKopecks, currency });
    const order = await env.placeOrder(customer, product.id, 1);
    return { admin, customer, product, order };
  }
  const rows = async (sql: string, params: unknown[] = []) =>
    (await env.application.pool.query(sql, params)).rows;
  const orderOf = async (who: { token: string }, id: string) =>
    (await env.call('GET', `/orders/${id}`, { token: who.token })).body;

  describe('paying', () => {
    it('accepts several payments, by different methods; paid only when they cover the total', async () => {
      const { customer, order } = await setup();

      const first = await env.payPart(customer, order.id, 40000, 'card');
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({
        status: 'pending',
        paidKopecks: 40000,
        remainingKopecks: 60000,
        paymentAmountKopecks: 40000,
        paymentMethod: 'card',
      });
      expect(first.body.paidAt).toBeNull();

      const second = await env.payPart(customer, order.id, 35000, 'paypal');
      expect(second.status).toBe(200);
      expect(second.body).toMatchObject({ status: 'pending', paidKopecks: 75000, paymentMethod: 'paypal' });

      const third = await env.payPart(customer, order.id, 25000, 'card');
      expect(third.status).toBe(200);
      expect(third.body).toMatchObject({ status: 'paid', paidKopecks: 100000, remainingKopecks: 0 });
      expect(third.body.paidAt).toEqual(expect.any(String));

      expect(card.authorizations.map((a) => a.amountKopecks)).toEqual([40000, 25000]);
      expect(paypal.currencies).toEqual(['RUB']);
      expect(await rows("SELECT amount_kopecks, method FROM payments WHERE status = 'approved' ORDER BY created_at")).toEqual([
        { amount_kopecks: 40000, method: 'card' },
        { amount_kopecks: 35000, method: 'paypal' },
        { amount_kopecks: 25000, method: 'card' },
      ]);
      expect(await orderOf(customer, order.id)).toMatchObject({ status: 'paid', paidKopecks: 100000 });
    });

    it('without an amount pays everything that is left, so the old single payment still works', async () => {
      const { customer, order } = await setup();
      await env.payPart(customer, order.id, 30000);
      const rest = await env.pay(customer, order.id);
      expect(rest.status).toBe(200);
      expect(rest.body).toMatchObject({ status: 'paid', paymentAmountKopecks: 70000 });
      expect(card.authorizations.map((a) => a.amountKopecks)).toEqual([30000, 70000]);

      const { customer: other, order: second } = await setup();
      const whole = await env.pay(other, second.id);
      expect(whole.body).toMatchObject({ status: 'paid', paymentAmountKopecks: 100000, paidKopecks: 100000 });
    });

    it('forbids overpayment: nothing is charged and nothing changes', async () => {
      const { customer, order } = await setup();
      await env.payPart(customer, order.id, 70000);
      card.authorizations.length = 0;

      const over = await env.payPart(customer, order.id, 30001);
      expect(over.status).toBe(409);
      expect(over.body.error.code).toBe('overpayment');
      expect(card.authorizations).toEqual([]);
      expect(await rows('SELECT 1 FROM payments')).toHaveLength(1);
      expect(await orderOf(customer, order.id)).toMatchObject({ status: 'pending', paidKopecks: 70000 });

      const exact = await env.payPart(customer, order.id, 30000, 'paypal');
      expect(exact.status).toBe(200);
      expect(exact.body.status).toBe('paid');
    });

    it('refuses a payment on an order that is already paid', async () => {
      const { customer, order } = await setup();
      await env.pay(customer, order.id);
      for (const amount of [undefined, 1, 100000]) {
        const reply = await env.payPart(customer, order.id, amount);
        expect(reply.status).toBe(409);
        expect(reply.body.error.code).toBe('order_already_paid');
      }
      expect(await rows('SELECT 1 FROM payments')).toHaveLength(1);
    });

    it('rejects amounts that are not positive whole numbers', async () => {
      const { customer, order } = await setup();
      for (const bad of [0, -100, 1.5, '1000', true, [100], {}]) {
        const reply = await env.payPart(customer, order.id, bad);
        expect(reply.status).toBe(400);
        expect(reply.body.error.code).toBe('invalid_amount');
      }
      expect(await rows('SELECT 1 FROM payments')).toEqual([]);
    });

    it('does not count a declined part: the order stays as it was and the rest is still due', async () => {
      const { customer, order } = await setup();
      await env.payPart(customer, order.id, 40000);

      const declined = await env.payPart(customer, order.id, 30000, 'card', DECLINED_CARD);
      expect(declined.status).toBe(402);
      expect(declined.body.order).toMatchObject({ status: 'pending', paidKopecks: 40000, remainingKopecks: 60000 });
      expect(await rows("SELECT 1 FROM payments WHERE status = 'declined'")).toHaveLength(1);

      const retry = await env.payPart(customer, order.id, 60000, 'paypal');
      expect(retry.body).toMatchObject({ status: 'paid', paidKopecks: 100000 });
    });

    it('lets a small part through, since the minimum applies to the whole order', async () => {
      const { customer, order } = await setup();
      const tiny = await env.payPart(customer, order.id, 100);
      expect(tiny.status).toBe(200);
      expect(tiny.body.paidKopecks).toBe(100);

      const { customer: other, order: small } = await setup(5000);
      const refused = await env.payPart(other, small.id, 1000);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('order_below_minimum');
    });

    it('is only for the owner of the order', async () => {
      const { order } = await setup();
      const stranger = await env.registerCustomer();
      const reply = await env.payPart(stranger, order.id, 1000);
      expect(reply.status).toBe(404);
      expect(await rows('SELECT 1 FROM payments')).toEqual([]);
    });

    it('works on the discounted total', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const product = await env.createProduct(admin, { priceKopecks: 20000 });
      const order = await env.placeOrder(customer, product.id, 1, 'SALE20');
      expect(order.totalKopecks).toBe(16000);
      expect((await env.payPart(customer, order.id, 16001)).status).toBe(409);
      await env.payPart(customer, order.id, 6000);
      expect((await env.payPart(customer, order.id, 10000, 'paypal')).body.status).toBe('paid');
    });

    it('cannot be delivered before it is fully paid', async () => {
      const { admin, customer, order } = await setup();
      await env.payPart(customer, order.id, 60000);
      const early = await env.deliver(admin, order.id);
      expect(early.status).toBe(409);
      expect(early.body.error.code).toBe('order_not_paid');
      await env.payPart(customer, order.id, 40000);
      expect((await env.deliver(admin, order.id)).status).toBe(200);
    });

    it('stays consistent when payments race: never more than the total', async () => {
      for (let round = 0; round < 3; round++) {
        const { customer, order } = await setup();
        const replies = await Promise.all([
          env.payPart(customer, order.id, 60000),
          env.payPart(customer, order.id, 60000, 'paypal'),
          env.payPart(customer, order.id, 60000),
        ]);
        expect(replies.map((r) => r.status).sort()).toEqual([200, 409, 409]);
        const state = await orderOf(customer, order.id);
        expect(state).toMatchObject({ status: 'pending', paidKopecks: 60000 });
        const [{ sum }] = await rows(
          "SELECT COALESCE(SUM(amount_kopecks), 0)::int AS sum FROM payments WHERE order_id = $1 AND status = 'approved'",
          [order.id],
        );
        expect(sum).toBe(60000);
      }
    });

    it('shows every payment of the order to support, with its own refunds', async () => {
      const { customer, order } = await setup();
      await env.payPart(customer, order.id, 40000);
      await env.payPart(customer, order.id, 60000, 'paypal');
      await env.cancel(customer, order.id, 'duplicate');
      const support = await env.staff('support');
      const view = await env.call('GET', `/payments?orderId=${order.id}`, { token: support.token });
      expect(view.status).toBe(200);
      expect(view.body).toHaveLength(2);
      for (const payment of view.body) {
        expect(payment.refunds).toEqual([expect.objectContaining({ status: 'succeeded', reason: 'duplicate' })]);
      }
    });
  });

  describe('cancelling', () => {
    it('refunds every successful payment through its own provider', async () => {
      const { customer, product, order } = await setup();
      const a = await env.payPart(customer, order.id, 40000, 'card');
      await env.payPart(customer, order.id, 35000, 'paypal');
      const c = await env.payPart(customer, order.id, 25000, 'card');
      expect(c.body.status).toBe('paid');

      const reply = await env.cancel(customer, order.id, 'changed my mind');
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ status: 'cancelled', paidKopecks: 100000 });
      expect(reply.body.refundIds).toHaveLength(3);

      expect(card.refunds.map((r) => r.amountKopecks)).toEqual([40000, 25000]);
      expect(card.refunds[0].reference).toBe(a.body.paymentId);
      expect(card.refunds[1].reference).toBe(c.body.paymentId);
      expect(paypal.refunds).toHaveLength(1);
      expect(paypal.refunds[0]).toMatchObject({ amountKopecks: 35000, currency: 'RUB' });

      const refunds = await rows('SELECT id, amount_kopecks, method, status, reason FROM refunds ORDER BY amount_kopecks');
      expect(refunds.map((r) => [r.amount_kopecks, r.method, r.status, r.reason])).toEqual([
        [25000, 'card', 'succeeded', 'changed my mind'],
        [35000, 'paypal', 'succeeded', 'changed my mind'],
        [40000, 'card', 'succeeded', 'changed my mind'],
      ]);
      expect([...reply.body.refundIds].sort()).toEqual(refunds.map((r) => r.id).sort());
      expect(await env.stockOf(product.id)).toBe(10);
    });

    it('refunds a partly paid order, which is still pending', async () => {
      const { customer, product, order } = await setup();
      await env.payPart(customer, order.id, 30000, 'paypal');
      expect(await env.stockOf(product.id)).toBe(9);

      const reply = await env.cancel(customer, order.id, 'too expensive');
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ status: 'cancelled', paidKopecks: 30000, remainingKopecks: 0 });
      expect(reply.body.refundIds).toHaveLength(1);
      expect(paypal.refunds).toHaveLength(1);
      expect(paypal.refunds[0]).toMatchObject({ amountKopecks: 30000, reason: 'too expensive' });
      expect(card.refunds).toEqual([]);
      expect(await env.stockOf(product.id)).toBe(10);
    });

    it('does not refund declined payments', async () => {
      const { customer, order } = await setup();
      await env.payPart(customer, order.id, 20000, 'card', DECLINED_CARD);
      await env.payPart(customer, order.id, 30000);
      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(200);
      expect(card.refunds.map((r) => r.amountKopecks)).toEqual([30000]);
      expect(await rows('SELECT 1 FROM refunds')).toHaveLength(1);
    });

    it('does not create refunds when nothing was paid, even if a payment was declined', async () => {
      const { customer, order } = await setup();
      await env.payPart(customer, order.id, 20000, 'card', DECLINED_CARD);
      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(200);
      expect(reply.body.refundIds).toEqual([]);
      expect(await rows('SELECT 1 FROM refunds')).toEqual([]);
      expect(mailer.sent[0].body).not.toContain('returned');
    });

    it('tells the customer about each returned payment', async () => {
      const { customer, order } = await setup();
      await env.payPart(customer, order.id, 40000, 'card');
      await env.payPart(customer, order.id, 25000, 'paypal');
      await env.cancel(customer, order.id, 'changed my mind');
      expect(mailer.sent).toHaveLength(1);
      const body = mailer.sent[0].body;
      expect(body).toContain('Reason: changed my mind');
      expect(body).toContain('400.00');
      expect(body).toContain('via card');
      expect(body).toContain('250.00');
      expect(body).toContain('via PayPal');
    });

    it('is refused once assembly started, for a partly paid order too', async () => {
      const { admin, customer, order } = await setup();
      await env.payPart(customer, order.id, 40000);
      await env.startAssembly(admin, order.id);
      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(409);
      expect(reply.body.error.code).toBe('order_assembly_started');
      expect(card.refunds).toEqual([]);
    });

    it('when one provider refuses: the order stays, and a retry returns only what is left', async () => {
      const { customer, product, order } = await setup();
      await env.payPart(customer, order.id, 40000, 'card');
      await env.payPart(customer, order.id, 60000, 'paypal');
      paypal.refundsFail = true;

      const failed = await env.cancel(customer, order.id, 'changed my mind');
      expect(failed.status).toBe(502);
      expect(failed.body.error).toMatchObject({ code: 'refund_failed', reason: 'paypal_unavailable' });
      expect(failed.body.order).toMatchObject({ status: 'paid', refundIds: [] });
      expect(await orderOf(customer, order.id)).toMatchObject({ status: 'paid', cancelledAt: null, refundIds: [] });
      expect(await env.stockOf(product.id)).toBe(9);
      expect(mailer.sent).toEqual([]);
      expect(card.refunds).toHaveLength(1);
      expect(paypal.refunds).toHaveLength(1);
      expect(await rows('SELECT method, status FROM refunds ORDER BY method')).toEqual([
        { method: 'card', status: 'succeeded' },
        { method: 'paypal', status: 'failed' },
      ]);

      paypal.refundsFail = false;
      const retry = await env.cancel(customer, order.id, 'changed my mind');
      expect(retry.status).toBe(200);
      expect(retry.body.status).toBe('cancelled');
      expect(retry.body.refundIds).toHaveLength(2);
      expect(card.refunds).toHaveLength(1); // the card payment is not refunded twice
      expect(paypal.refunds).toHaveLength(2);
      expect(await rows("SELECT 1 FROM refunds WHERE status = 'succeeded'")).toHaveLength(2);
      expect(await env.stockOf(product.id)).toBe(10);
      expect(mailer.sent).toHaveLength(1);
      expect(mailer.sent[0].body.match(/will be returned/g)).toHaveLength(2);
    });

    it('refunds partial payments in the currency of the order', async () => {
      const { customer, order } = await setup(10000, 'USD');
      await env.payPart(customer, order.id, 4000, 'paypal');
      await env.payPart(customer, order.id, 6000, 'card');
      await env.cancel(customer, order.id);
      expect(paypal.refunds[0]).toMatchObject({ amountKopecks: 4000, currency: 'USD' });
      expect(card.refunds[0]).toMatchObject({ amountKopecks: 6000, currency: 'USD' });
    });
  });
});
