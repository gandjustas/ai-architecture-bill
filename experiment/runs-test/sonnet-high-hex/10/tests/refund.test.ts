import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestEnv } from './helpers/harness';
import { RecordingCardProcessor, RecordingNotificationSender, RecordingPayPalGateway } from './helpers/recorders';

describe('cancelling a paid order: refund, stock and notification', () => {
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
    card.refundsFail = false;
    paypal.refunds.length = 0;
    paypal.refundsFail = false;
    mailer.sent.length = 0;
    mailer.failing = false;
  });

  async function setup(quantity = 3) {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock: 10, priceKopecks: 15050 });
    const order = await env.placeOrder(customer, product.id, quantity);
    return { admin, customer, product, order };
  }

  const refundRows = async (orderId: string) =>
    (await env.application.pool.query('SELECT * FROM refunds WHERE order_id = $1 ORDER BY created_at', [orderId]))
      .rows;

  describe('refund through the provider that took the payment', () => {
    it('refunds a card payment to the card processor and cancels the order', async () => {
      const { customer, product, order } = await setup(3);
      const paid = await env.pay(customer, order.id);
      const reply = await env.cancel(customer, order.id);

      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ id: order.id, status: 'cancelled', refundIds: [expect.any(String)] });
      expect(reply.body.cancelledAt).toEqual(expect.any(String));

      expect(card.refunds).toEqual([
        { reference: paid.body.paymentId, amountKopecks: 45150, currency: 'RUB', reason: 'changed my mind' },
      ]);
      expect(paypal.refunds).toEqual([]);

      const rows = await refundRows(order.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: reply.body.refundIds[0],
        payment_id: paid.body.paymentId,
        amount_kopecks: 45150,
        method: 'card',
        status: 'succeeded',
      });
      expect(await env.stockOf(product.id)).toBe(10);
    });

    it('refunds a PayPal payment to PayPal, not to the card processor', async () => {
      const { customer, product, order } = await setup(2);
      await env.payWithPayPal(customer, order.id);
      const reply = await env.cancel(customer, order.id);

      expect(reply.status).toBe(200);
      expect(reply.body.status).toBe('cancelled');
      expect(card.refunds).toEqual([]);
      expect(paypal.refunds).toHaveLength(1);
      expect(paypal.refunds[0]).toMatchObject({ amountKopecks: 30100 });
      expect(paypal.refunds[0].captureId).toContain('PAYPAL-CAPTURE-');

      const rows = await refundRows(order.id);
      expect(rows[0]).toMatchObject({ method: 'paypal', status: 'succeeded', amount_kopecks: 30100 });
      expect(await env.stockOf(product.id)).toBe(10);
    });

    it('refunds the payment that was actually approved after a declined attempt with another method', async () => {
      const { customer, order } = await setup(1);
      expect((await env.payWithPayPal(customer, order.id, 'declined@paypal.test')).status).toBe(402);
      expect((await env.pay(customer, order.id)).status).toBe(200);
      expect((await env.cancel(customer, order.id)).status).toBe(200);
      expect(card.refunds).toHaveLength(1);
      expect(paypal.refunds).toEqual([]);
    });

    it('does not create a refund when an unpaid order is cancelled', async () => {
      const { customer, product, order } = await setup(3);
      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(200);
      expect(reply.body.refundIds).toEqual([]);
      expect(await refundRows(order.id)).toEqual([]);
      expect(card.refunds).toEqual([]);
      expect(await env.stockOf(product.id)).toBe(10);
    });

    it('refunds only once: a second cancellation is refused', async () => {
      const { customer, order } = await setup();
      await env.pay(customer, order.id);
      expect((await env.cancel(customer, order.id)).status).toBe(200);
      const again = await env.cancel(customer, order.id);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('order_already_cancelled');
      expect(await refundRows(order.id)).toHaveLength(1);
      expect(card.refunds).toHaveLength(1);
    });

    it('refunds only once when the same paid order is cancelled concurrently', async () => {
      const { customer, product, order } = await setup(3);
      await env.pay(customer, order.id);
      const replies = await Promise.all([1, 2, 3].map(() => env.cancel(customer, order.id)));
      expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await refundRows(order.id)).toHaveLength(1);
      expect(card.refunds).toHaveLength(1);
      expect(await env.stockOf(product.id)).toBe(10);
    });

    it('lets an administrator cancel (and refund) a customer order, but not another customer', async () => {
      const { admin, customer, product, order } = await setup(3);
      await env.pay(customer, order.id);
      const stranger = await env.registerCustomer();
      expect((await env.cancel(stranger, order.id)).status).toBe(404);
      expect(card.refunds).toEqual([]);

      const reply = await env.cancel(admin, order.id);
      expect(reply.status).toBe(200);
      expect(reply.body.refundIds).toEqual([expect.any(String)]);
      expect(await env.stockOf(product.id)).toBe(10);
      expect((await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body).toMatchObject({
        status: 'cancelled',
        refundIds: reply.body.refundIds,
      });
    });
  });

  describe('when the provider refuses the refund', () => {
    it('keeps the order paid, keeps the stock written off and records the failed attempt', async () => {
      const { customer, product, order } = await setup(3);
      await env.pay(customer, order.id);
      card.refundsFail = true;

      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(502);
      expect(reply.body.error).toMatchObject({ code: 'refund_failed', reason: 'processor_unavailable' });
      expect(reply.body.order.status).toBe('paid');

      expect((await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body).toMatchObject({
        status: 'paid',
        cancelledAt: null,
        refundIds: [],
      });
      expect(await env.stockOf(product.id)).toBe(7);
      const rows = await refundRows(order.id);
      expect(rows.map((r) => r.status)).toEqual(['failed']);
      expect(mailer.sent).toEqual([]);
    });

    it('can be cancelled once the provider works again', async () => {
      const { customer, product, order } = await setup(3);
      await env.pay(customer, order.id);
      paypal.refundsFail = false;
      card.refundsFail = true;
      expect((await env.cancel(customer, order.id)).status).toBe(502);

      card.refundsFail = false;
      expect((await env.cancel(customer, order.id)).status).toBe(200);
      expect((await refundRows(order.id)).map((r) => r.status)).toEqual(['failed', 'succeeded']);
      expect(await env.stockOf(product.id)).toBe(10);
    });

    it('reports a failing PayPal refund the same way', async () => {
      const { customer, order } = await setup(1);
      await env.payWithPayPal(customer, order.id);
      paypal.refundsFail = true;
      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(502);
      expect(reply.body.order.status).toBe('paid');
    });
  });

  describe('delivery', () => {
    it('lets an administrator mark a paid order as delivered', async () => {
      const { admin, customer, order } = await setup();
      await env.pay(customer, order.id);
      const reply = await env.deliver(admin, order.id);
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ id: order.id, status: 'delivered' });
      expect(reply.body.deliveredAt).toEqual(expect.any(String));
      expect((await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body.status).toBe(
        'delivered',
      );
    });

    it('is not available to customers or anonymous users', async () => {
      const { customer, order } = await setup();
      await env.pay(customer, order.id);
      expect((await env.deliver(customer, order.id)).status).toBe(403);
      expect((await env.call('POST', `/orders/${order.id}/deliver`)).status).toBe(401);
      expect((await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body.status).toBe('paid');
    });

    it('only works for paid orders that are not yet delivered', async () => {
      const { admin, customer, order } = await setup();
      const unpaid = await env.deliver(admin, order.id);
      expect(unpaid.status).toBe(409);
      expect(unpaid.body.error.code).toBe('order_not_paid');

      await env.pay(customer, order.id);
      expect((await env.deliver(admin, order.id)).status).toBe(200);
      const twice = await env.deliver(admin, order.id);
      expect(twice.status).toBe(409);
      expect(twice.body.error.code).toBe('order_already_delivered');

      const other = await env.placeOrder(customer, (await env.createProduct(admin)).id);
      await env.cancel(customer, other.id);
      const cancelled = await env.deliver(admin, other.id);
      expect(cancelled.status).toBe(409);
      expect(cancelled.body.error.code).toBe('order_cancelled');

      expect((await env.deliver(admin, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    });

    it('makes cancellation impossible: no refund, no stock change, no notification', async () => {
      const { admin, customer, product, order } = await setup(3);
      await env.pay(customer, order.id);
      await env.deliver(admin, order.id);

      for (const who of [customer, admin]) {
        const reply = await env.cancel(who, order.id);
        expect(reply.status).toBe(409);
        expect(reply.body.error.code).toBe('order_already_delivered');
      }
      expect(card.refunds).toEqual([]);
      expect(await refundRows(order.id)).toEqual([]);
      expect(await env.stockOf(product.id)).toBe(7);
      expect(mailer.sent).toEqual([]);
    });

    it('stays consistent when delivery and cancellation race', async () => {
      const admin = await env.admin();
      for (let round = 0; round < 4; round++) {
        const customer = await env.registerCustomer();
        const product = await env.createProduct(admin, { stock: 5 });
        const order = await env.placeOrder(customer, product.id, 2);
        await env.pay(customer, order.id);

        const [deliver, cancel] = await Promise.all([env.deliver(admin, order.id), env.cancel(customer, order.id)]);
        const final = (await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body.status;
        const refunds = await refundRows(order.id);

        if (final === 'delivered') {
          expect([deliver.status, cancel.status]).toEqual([200, 409]);
          expect(refunds).toEqual([]);
          expect(await env.stockOf(product.id)).toBe(3);
        } else {
          expect(final).toBe('cancelled');
          expect([deliver.status, cancel.status]).toEqual([409, 200]);
          expect(refunds).toHaveLength(1);
          expect(await env.stockOf(product.id)).toBe(5);
        }
      }
    });
  });

  describe('customer notification', () => {
    it('tells the customer about the cancellation and the refund', async () => {
      const { customer, order } = await setup(3);
      await env.pay(customer, order.id);
      await env.cancel(customer, order.id);

      expect(mailer.sent).toHaveLength(1);
      expect(mailer.sent[0].to).toBe(customer.email);
      expect(mailer.sent[0].subject).toContain(order.id);
      expect(mailer.sent[0].body).toContain('cancelled');
      expect(mailer.sent[0].body).toContain('451.50 RUB');
      expect(mailer.sent[0].body).toContain('card');
    });

    it('mentions PayPal when the money goes back through PayPal', async () => {
      const { customer, order } = await setup(1);
      await env.payWithPayPal(customer, order.id);
      await env.cancel(customer, order.id);
      expect(mailer.sent[0].body).toContain('PayPal');
      expect(mailer.sent[0].body).toContain('150.50 RUB');
    });

    it('also notifies about the cancellation of an unpaid order, without refund text', async () => {
      const { customer, order } = await setup();
      await env.cancel(customer, order.id);
      expect(mailer.sent).toHaveLength(1);
      expect(mailer.sent[0].to).toBe(customer.email);
      expect(mailer.sent[0].body).not.toContain('returned');
    });

    it("notifies the customer (not the administrator) when an administrator cancels the order", async () => {
      const { admin, customer, order } = await setup();
      await env.pay(customer, order.id);
      await env.cancel(admin, order.id);
      expect(mailer.sent.map((m) => m.to)).toEqual([customer.email]);
    });

    it('sends nothing when the cancellation is refused', async () => {
      const { customer, order } = await setup();
      await env.cancel(customer, order.id);
      mailer.sent.length = 0;
      expect((await env.cancel(customer, order.id)).status).toBe(409);
      expect(mailer.sent).toEqual([]);
    });

    it('does not fail the cancellation when the notification cannot be sent', async () => {
      const { customer, product, order } = await setup(3);
      await env.pay(customer, order.id);
      mailer.failing = true;
      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(200);
      expect(reply.body.status).toBe('cancelled');
      expect(await env.stockOf(product.id)).toBe(10);
    });
  });
});
