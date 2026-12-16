import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ADDRESS as ADDRESS } from './helpers/fixtures';
import { Order } from '../src/orders/domain/order';
import { DomainError } from '../src/shared/kernel/errors';
import { TestEnv } from './helpers/harness';
import { RecordingCardProcessor, RecordingNotificationSender, RecordingPayPalGateway } from './helpers/recorders';

const NOW = new Date('2026-06-15T12:00:00Z');
const LATER = new Date('2026-06-15T13:00:00Z');
const ITEM = { productId: 'p1', productName: 'Pen', unitPriceKopecks: 5000, currency: 'RUB' as const, quantity: 3 };
const place = () => Order.place({ id: 'o', userId: 'u', items: [ITEM], now: NOW, deliveryAddress: ADDRESS });

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return 'no_error';
}

describe('order assembly and cancellation reason (domain)', () => {
  it('assembly starts once, on a pending or a paid order', () => {
    const pending = place();
    expect(pending.assemblyStarted).toBe(false);
    expect(pending.assemblyStartedAt).toBeNull();
    pending.startAssembly(NOW);
    expect(pending.assemblyStarted).toBe(true);
    expect(pending.assemblyStartedAt).toEqual(NOW);
    expect(codeOf(() => pending.startAssembly(LATER))).toBe('order_assembly_already_started');
    expect(pending.assemblyStartedAt).toEqual(NOW);

    const paid = place();
    paid.markPaid(NOW);
    paid.startAssembly(NOW);
    expect(paid.assemblyStarted).toBe(true);
    expect(paid.status).toBe('paid');
  });

  it('assembly cannot start on a cancelled or a delivered order', () => {
    const cancelled = place();
    cancelled.cancel(NOW, 'nope');
    expect(codeOf(() => cancelled.startAssembly(NOW))).toBe('order_cancelled');

    const delivered = place();
    delivered.markPaid(NOW);
    delivered.markDelivered(NOW);
    expect(codeOf(() => delivered.startAssembly(NOW))).toBe('order_already_delivered');
  });

  it('an order whose assembly started cannot be cancelled, paid or not', () => {
    const pending = place();
    pending.startAssembly(NOW);
    expect(codeOf(() => pending.assertCancellable())).toBe('order_assembly_started');
    expect(codeOf(() => pending.cancel(NOW, 'late'))).toBe('order_assembly_started');
    expect(pending.status).toBe('pending');

    const paid = place();
    paid.markPaid(NOW);
    paid.startAssembly(NOW);
    expect(codeOf(() => paid.cancel(NOW, 'late', { refundedKopecks: 15000, refundIds: ['refund-1'] }))).toBe('order_assembly_started');
    expect(paid.status).toBe('paid');
    expect(paid.cancellationReason).toBeNull();
  });

  it('an unpaid order whose assembly started can still be paid, and then still not cancelled', () => {
    const order = place();
    order.startAssembly(NOW);
    expect(() => order.assertPayable()).not.toThrow();
    order.markPaid(LATER);
    expect(codeOf(() => order.assertCancellable())).toBe('order_assembly_started');
  });

  it('cancelling needs a reason, which is trimmed and kept', () => {
    for (const bad of [undefined, null, '', '   ', 42, 'x'.repeat(501)]) {
      const order = place();
      expect(codeOf(() => order.cancel(NOW, bad as string))).toBe('invalid_reason');
      expect(order.status).toBe('pending');
    }
    const order = place();
    order.cancel(NOW, '  wrong size  ');
    expect(order.cancellationReason).toBe('wrong size');
  });
});

describe('order assembly and cancellation reason (HTTP)', () => {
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
  const orderOf = async (who: { token: string }, id: string) =>
    (await env.call('GET', `/orders/${id}`, { token: who.token })).body;

  describe('starting assembly', () => {
    it('is allowed to administrators only', async () => {
      const { customer, order } = await setup();
      const manager = await env.staff('manager');
      const support = await env.staff('support');

      for (const who of [customer, manager, support]) {
        const reply = await env.startAssembly(who, order.id);
        expect(reply.status).toBe(403);
      }
      const anonymous = await env.call('POST', `/orders/${order.id}/start-assembly`);
      expect(anonymous.status).toBe(401);
      expect((await orderOf(customer, order.id)).assemblyStarted).toBe(false);
    });

    it('marks an unpaid order and shows the flag to its owner', async () => {
      const { admin, customer, order } = await setup();
      expect(await orderOf(customer, order.id)).toMatchObject({ assemblyStarted: false, assemblyStartedAt: null });

      const reply = await env.startAssembly(admin, order.id);
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ id: order.id, status: 'pending', assemblyStarted: true });
      expect(reply.body.assemblyStartedAt).toEqual(expect.any(String));

      const seen = await orderOf(customer, order.id);
      expect(seen).toMatchObject({ assemblyStarted: true, status: 'pending' });
      const listed = await env.call('GET', '/orders', { token: customer.token });
      expect(listed.body[0].assemblyStarted).toBe(true);
    });

    it('marks a paid order and leaves it paid', async () => {
      const { admin, customer, order } = await setup();
      await env.pay(customer, order.id);
      const reply = await env.startAssembly(admin, order.id);
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ status: 'paid', assemblyStarted: true });
    });

    it('works once only', async () => {
      const { admin, order } = await setup();
      expect((await env.startAssembly(admin, order.id)).status).toBe(200);
      const again = await env.startAssembly(admin, order.id);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('order_assembly_already_started');
    });

    it('is refused for unknown, cancelled and delivered orders', async () => {
      const { admin, customer, order } = await setup();
      expect((await env.startAssembly(admin, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
      expect((await env.startAssembly(admin, 'nonsense')).status).toBe(404);

      await env.cancel(customer, order.id);
      const cancelled = await env.startAssembly(admin, order.id);
      expect(cancelled.status).toBe(409);
      expect(cancelled.body.error.code).toBe('order_cancelled');

      const second = await env.placeOrder(customer, (await env.createProduct(admin, { stock: 5, priceKopecks: 15050 })).id);
      await env.pay(customer, second.id);
      await env.deliver(admin, second.id);
      const delivered = await env.startAssembly(admin, second.id);
      expect(delivered.status).toBe(409);
      expect(delivered.body.error.code).toBe('order_already_delivered');
    });

    it('does not stop a paid, assembled order from being delivered', async () => {
      const { admin, customer, order } = await setup();
      await env.pay(customer, order.id);
      await env.startAssembly(admin, order.id);
      const reply = await env.deliver(admin, order.id);
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ status: 'delivered', assemblyStarted: true });
    });
  });

  describe('cancelling after assembly started', () => {
    it('is refused for a paid order, whoever asks: no refund, no stock change, no notification', async () => {
      const { admin, customer, product, order } = await setup(3);
      await env.pay(customer, order.id);
      await env.startAssembly(admin, order.id);

      for (const who of [customer, admin]) {
        const reply = await env.cancel(who, order.id, 'too late');
        expect(reply.status).toBe(409);
        expect(reply.body.error.code).toBe('order_assembly_started');
      }
      expect(card.refunds).toEqual([]);
      expect(await refundRows(order.id)).toEqual([]);
      expect(await env.stockOf(product.id)).toBe(7);
      expect(mailer.sent).toEqual([]);
      expect(await orderOf(customer, order.id)).toMatchObject({
        status: 'paid',
        refundIds: [],
        cancelledAt: null,
        cancellationReason: null,
      });
    });

    it('is refused for an unpaid order too', async () => {
      const { admin, customer, product, order } = await setup(3);
      await env.startAssembly(admin, order.id);

      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(409);
      expect(reply.body.error.code).toBe('order_assembly_started');
      expect(await env.stockOf(product.id)).toBe(7);
      expect(mailer.sent).toEqual([]);
      expect((await orderOf(customer, order.id)).status).toBe('pending');
    });

    it('an unpaid assembled order can still be paid, but then not cancelled either', async () => {
      const { admin, customer, order } = await setup();
      await env.startAssembly(admin, order.id);
      const paid = await env.pay(customer, order.id);
      expect(paid.status).toBe(200);
      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(409);
      expect(reply.body.error.code).toBe('order_assembly_started');
      expect(card.refunds).toEqual([]);
    });

    it('is still possible while assembly has not started', async () => {
      const { admin, customer, product, order } = await setup(3);
      await env.pay(customer, order.id);
      const other = await env.placeOrder(customer, product.id, 2);
      await env.startAssembly(admin, other.id); // another order's assembly changes nothing here

      const reply = await env.cancel(customer, order.id);
      expect(reply.status).toBe(200);
      expect(reply.body.status).toBe('cancelled');
      expect(await env.stockOf(product.id)).toBe(8);
    });

    it('stays consistent when starting assembly and cancelling race', async () => {
      const admin = await env.admin();
      for (let round = 0; round < 4; round++) {
        const customer = await env.registerCustomer();
        const product = await env.createProduct(admin, { stock: 5, priceKopecks: 15050 });
        const order = await env.placeOrder(customer, product.id, 2);
        await env.pay(customer, order.id);

        const [assembly, cancel] = await Promise.all([
          env.startAssembly(admin, order.id),
          env.cancel(customer, order.id),
        ]);
        const final = await orderOf(customer, order.id);
        const refunds = await refundRows(order.id);

        if (final.status === 'cancelled') {
          expect([assembly.status, cancel.status]).toEqual([409, 200]);
          expect(final.assemblyStarted).toBe(false);
          expect(refunds).toHaveLength(1);
          expect(await env.stockOf(product.id)).toBe(5);
        } else {
          expect(final).toMatchObject({ status: 'paid', assemblyStarted: true });
          expect([assembly.status, cancel.status]).toEqual([200, 409]);
          expect(refunds).toEqual([]);
          expect(await env.stockOf(product.id)).toBe(3);
        }
      }
    });
  });

  describe('cancellation reason', () => {
    it('is required: without it nothing changes', async () => {
      const { customer, product, order } = await setup(3);
      await env.pay(customer, order.id);

      for (const bad of [null, '', '   ', 123, ['x'], 'x'.repeat(501)]) {
        const reply = await env.cancel(customer, order.id, bad);
        expect(reply.status).toBe(400);
        expect(reply.body.error.code).toBe('invalid_reason');
      }
      const noBody = await env.call('POST', `/orders/${order.id}/cancel`, { token: customer.token });
      expect(noBody.status).toBe(400);
      expect(noBody.body.error.code).toBe('invalid_reason');

      expect(card.refunds).toEqual([]);
      expect(await refundRows(order.id)).toEqual([]);
      expect(await env.stockOf(product.id)).toBe(7);
      expect(mailer.sent).toEqual([]);
      expect((await orderOf(customer, order.id)).status).toBe('paid');
    });

    it('is checked after the role: a role that cannot cancel gets 403, not 400', async () => {
      const { order } = await setup();
      const support = await env.staff('support');
      const reply = await env.cancel(support, order.id, '');
      expect(reply.status).toBe(403);
    });

    it('of a paid order goes to the order, the refund row, the provider, and the notification', async () => {
      const { customer, order } = await setup(3);
      const paid = await env.pay(customer, order.id);
      const reply = await env.cancel(customer, order.id, '  ordered by mistake  ');

      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ status: 'cancelled', cancellationReason: 'ordered by mistake' });
      expect(await orderOf(customer, order.id)).toMatchObject({ cancellationReason: 'ordered by mistake' });

      expect(card.refunds).toEqual([
        { reference: paid.body.paymentId, amountKopecks: 45150, currency: 'RUB', reason: 'ordered by mistake' },
      ]);
      const rows = await refundRows(order.id);
      expect(rows).toHaveLength(1);
      expect(rows[0].reason).toBe('ordered by mistake');

      expect(mailer.sent).toHaveLength(1);
      expect(mailer.sent[0].body).toContain('Reason: ordered by mistake');
      expect(mailer.sent[0].body).toContain('will be returned');
    });

    it('of a PayPal-paid order reaches PayPal as well', async () => {
      const { customer, order } = await setup(1);
      await env.payWithPayPal(customer, order.id);
      const reply = await env.cancel(customer, order.id, 'found it cheaper');
      expect(reply.status).toBe(200);
      expect(paypal.refunds).toHaveLength(1);
      expect(paypal.refunds[0].reason).toBe('found it cheaper');
      expect((await refundRows(order.id))[0].reason).toBe('found it cheaper');
    });

    it('of an unpaid order is stored and sent in the notification, without a refund', async () => {
      const { customer, order } = await setup(3);
      const reply = await env.cancel(customer, order.id, 'changed my plans');
      expect(reply.status).toBe(200);
      expect(reply.body.cancellationReason).toBe('changed my plans');
      expect(card.refunds).toEqual([]);
      expect(mailer.sent).toHaveLength(1);
      expect(mailer.sent[0].body).toContain('Reason: changed my plans');
      expect(mailer.sent[0].body).not.toContain('returned');
    });

    it('is given by an administrator cancelling someone else\'s order, who is the one asked', async () => {
      const { admin, customer, order } = await setup(3);
      await env.pay(customer, order.id);
      const reply = await env.cancel(admin, order.id, 'out of stock at the warehouse');
      expect(reply.status).toBe(200);
      expect(reply.body.cancellationReason).toBe('out of stock at the warehouse');
      expect(mailer.sent[0].body).toContain('Reason: out of stock at the warehouse');
    });

    it('is visible to support in the payment view of the refund', async () => {
      const { customer, order } = await setup(3);
      const paid = await env.pay(customer, order.id);
      await env.cancel(customer, order.id, 'duplicate order');
      const support = await env.staff('support');
      const view = await env.call('GET', `/payments/${paid.body.paymentId}`, { token: support.token });
      expect(view.status).toBe(200);
      expect(view.body.refunds).toEqual([expect.objectContaining({ status: 'succeeded', reason: 'duplicate order' })]);
    });

    it('is not stored when the provider refuses the refund: the order stays as it was', async () => {
      const { customer, product, order } = await setup(3);
      await env.pay(customer, order.id);
      card.refundsFail = true;

      const reply = await env.cancel(customer, order.id, 'changed my mind');
      expect(reply.status).toBe(502);
      expect(reply.body.error.code).toBe('refund_failed');
      expect(reply.body.order).toMatchObject({ status: 'paid', cancellationReason: null });
      expect(await orderOf(customer, order.id)).toMatchObject({ status: 'paid', cancellationReason: null });
      expect(await env.stockOf(product.id)).toBe(7);
      expect(mailer.sent).toEqual([]);

      const rows = await refundRows(order.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'failed', reason: 'changed my mind' });
    });

    it('a reason given on a rejected cancellation is not kept', async () => {
      const { admin, customer, order } = await setup(3);
      await env.startAssembly(admin, order.id);
      await env.cancel(customer, order.id, 'sorry');
      expect((await orderOf(customer, order.id)).cancellationReason).toBeNull();
    });
  });
});
