import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseItemReturns } from '../src/orders/domain/item-returns';
import { Order } from '../src/orders/domain/order';
import { DomainError } from '../src/shared/kernel/errors';
import { DEFAULT_ADDRESS as ADDRESS } from './helpers/fixtures';
import { TestEnv } from './helpers/harness';
import { RecordingCardProcessor, RecordingNotificationSender, RecordingPayPalGateway } from './helpers/recorders';

const NOW = new Date('2026-06-15T12:00:00Z');

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return 'no_error';
}

describe('refunding part of an order (domain)', () => {
  const line = (productId: string, unitPriceKopecks: number, quantity: number) => ({
    productId,
    productName: productId.toUpperCase(),
    unitPriceKopecks,
    currency: 'RUB' as const,
    quantity,
  });
  const paidOrder = (items: ReturnType<typeof line>[], promoCode?: string) => {
    const order = Order.place({ id: 'o', userId: 'u', items, now: NOW, deliveryAddress: ADDRESS, promoCode });
    order.markPaid(NOW);
    return order;
  };

  it('values the returned units at the order discount', () => {
    const plain = paidOrder([line('a', 20000, 2), line('b', 30000, 1)]);
    expect(plain.planReturn([{ productId: 'a', quantity: 1 }]).totalRefundKopecks).toBe(20000);

    const discounted = paidOrder([line('a', 20000, 1), line('b', 30000, 1)], 'SALE20');
    expect(discounted.totalKopecks).toBe(40000);
    expect(discounted.planReturn([{ productId: 'a', quantity: 1 }]).totalRefundKopecks).toBe(16000);
    expect(discounted.planReturn([{ productId: 'b', quantity: 1 }]).totalRefundKopecks).toBe(24000);
    expect(
      discounted.planReturn([{ productId: 'a', quantity: 1 }, { productId: 'b', quantity: 1 }]).totalRefundKopecks,
    ).toBe(40000);
  });

  it('adds up to exactly what was paid, however the units are returned (rounding included)', () => {
    const order = paidOrder([line('a', 4999, 3)], 'SALE20');
    expect(order.totalKopecks).toBe(11998);
    let before = 0;
    const steps: number[] = [];
    for (let unit = 0; unit < 3; unit++) {
      const plan = order.planReturn([{ productId: 'a', quantity: 1 }]);
      steps.push(plan.totalRefundKopecks - before);
      order.registerReturn(plan.items, { refundedKopecks: plan.totalRefundKopecks, refundIds: [`r${unit}`] });
      before = plan.totalRefundKopecks;
    }
    expect(steps).toEqual([4000, 3999, 3999]);
    expect(before).toBe(11998);
    expect(order.items[0].returnedQuantity).toBe(3);
    expect(order.refundedKopecks).toBe(11998);
    expect(order.refundIds).toEqual(['r0', 'r1', 'r2']);
  });

  it('refuses units that are not there, or not any more', () => {
    const order = paidOrder([line('a', 20000, 2)]);
    expect(codeOf(() => order.planReturn([]))).toBe('invalid_items');
    expect(codeOf(() => order.planReturn([{ productId: 'zzz', quantity: 1 }]))).toBe('item_not_in_order');
    expect(codeOf(() => order.planReturn([{ productId: 'a', quantity: 0 }]))).toBe('invalid_quantity');
    expect(codeOf(() => order.planReturn([{ productId: 'a', quantity: 1.5 }]))).toBe('invalid_quantity');
    expect(codeOf(() => order.planReturn([{ productId: 'a', quantity: 3 }]))).toBe('return_exceeds_order');
    expect(
      codeOf(() => order.planReturn([{ productId: 'a', quantity: 1 }, { productId: 'a', quantity: 1 }])),
    ).toBe('duplicate_item');
    const plan = order.planReturn([{ productId: 'a', quantity: 2 }]);
    order.registerReturn(plan.items, { refundedKopecks: 40000, refundIds: ['r'] });
    expect(codeOf(() => order.planReturn([{ productId: 'a', quantity: 1 }]))).toBe('return_exceeds_order');
    expect(order.unitsToRestock()).toEqual([]);
  });

  it('only a paid or delivered order is refundable', () => {
    const pending = Order.place({ id: 'o', userId: 'u', items: [line('a', 20000, 1)], now: NOW, deliveryAddress: ADDRESS });
    expect(codeOf(() => pending.planReturn([{ productId: 'a', quantity: 1 }]))).toBe('order_not_paid');
    pending.registerPayment(5000, NOW);
    expect(codeOf(() => pending.planReturn([{ productId: 'a', quantity: 1 }]))).toBe('order_not_paid');

    const delivered = paidOrder([line('a', 20000, 1)]);
    delivered.markDelivered(NOW);
    expect(codeOf(() => delivered.planReturn([{ productId: 'a', quantity: 1 }]))).toBe('no_error');

    const cancelled = paidOrder([line('a', 20000, 1)]);
    cancelled.cancel(NOW, 'no', { refundedKopecks: 20000, refundIds: ['r'] });
    expect(codeOf(() => cancelled.planReturn([{ productId: 'a', quantity: 1 }]))).toBe('order_cancelled');
  });

  it('cancelling puts back only the units that are still with the customer', () => {
    const order = paidOrder([line('a', 20000, 3), line('b', 30000, 1)]);
    const plan = order.planReturn([{ productId: 'a', quantity: 2 }, { productId: 'b', quantity: 1 }]);
    order.registerReturn(plan.items, { refundedKopecks: 70000, refundIds: ['r1'] });
    expect(order.unitsToRestock()).toEqual([{ productId: 'a', quantity: 1 }]);
    // what was returned so far does not cover everything paid: cancelling still needs the rest
    expect(codeOf(() => order.cancel(NOW, 'no', { refundedKopecks: 70000, refundIds: ['r1'] }))).toBe('refund_required');
    order.cancel(NOW, 'no', { refundedKopecks: 90000, refundIds: ['r1', 'r2'] });
    expect(order).toMatchObject({ status: 'cancelled', refundedKopecks: 90000, refundIds: ['r1', 'r2'] });
  });

  it('reads the items of a request', () => {
    expect(parseItemReturns([{ productId: 'a', quantity: 2 }])).toEqual([{ productId: 'a', quantity: 2 }]);
    for (const bad of [undefined, null, {}, [], 'a', [null], [{}], [{ productId: '', quantity: 1 }], [{ productId: 3, quantity: 1 }]]) {
      expect(codeOf(() => parseItemReturns(bad))).toBe('invalid_items');
    }
    for (const quantity of [undefined, 0, -1, 1.5, '2', null]) {
      expect(codeOf(() => parseItemReturns([{ productId: 'a', quantity }]))).toBe('invalid_quantity');
    }
  });
});

describe('refunding part of an order (HTTP)', () => {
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
  });

  const rows = async (sql: string, params: unknown[] = []) =>
    (await env.application.pool.query(sql, params)).rows;
  const orderOf = async (who: { token: string }, id: string) =>
    (await env.call('GET', `/orders/${id}`, { token: who.token })).body;

  /** A paid order of `quantity` units of one product at `price` each, and a manager and an admin of its region. */
  async function setup(price = 10000, quantity = 10, promoCode?: string) {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock: 50, priceKopecks: price });
    const order = await env.placeOrder(customer, product.id, quantity, promoCode);
    const manager = await env.staff('manager');
    return { admin, manager, customer, product, order };
  }
  const units = (productId: string, quantity: number) => [{ productId, quantity }];
  const stockAfterOrder = (quantity: number) => 50 - quantity;

  describe('who may refund', () => {
    it('managers and administrators of the order\'s region', async () => {
      const { admin, manager, customer, product, order } = await setup();
      await env.pay(customer, order.id);
      expect((await env.refundItems(manager, order.id, units(product.id, 1))).status).toBe(200);
      expect((await env.refundItems(admin, order.id, units(product.id, 1))).status).toBe(200);
      expect(await rows('SELECT 1 FROM refunds')).toHaveLength(2);
    });

    it('not customers (not even the owner), not support, not anonymous', async () => {
      const { customer, product, order } = await setup();
      await env.pay(customer, order.id);
      const support = await env.staff('support');
      for (const who of [customer, support]) {
        expect((await env.refundItems(who, order.id, units(product.id, 1))).status).toBe(403);
      }
      expect((await env.call('POST', `/orders/${order.id}/refund`, { body: {} })).status).toBe(401);
      expect(await rows('SELECT 1 FROM refunds')).toEqual([]);
      expect(card.refunds).toEqual([]);
    });

    it('not staff of another region: the order does not exist for them', async () => {
      const { customer, product, order } = await setup();
      await env.pay(customer, order.id);
      const kazanManager = await env.staff('manager', undefined, 'kazan');
      const kazanAdmin = await env.staff('admin', undefined, 'kazan');
      for (const who of [kazanManager, kazanAdmin]) {
        expect((await env.refundItems(who, order.id, units(product.id, 1))).status).toBe(404);
      }
      expect((await env.refundItems(kazanManager, '00000000-0000-4000-8000-000000000000', units(product.id, 1))).status).toBe(404);
      expect(await rows('SELECT 1 FROM refunds')).toEqual([]);
    });
  });

  describe('refunding', () => {
    it('returns the value of the units, keeps the order, and puts the units back in stock', async () => {
      const { manager, customer, product, order } = await setup(10000, 10);
      const paid = await env.pay(customer, order.id);
      expect(await env.stockOf(product.id)).toBe(stockAfterOrder(10));

      const reply = await env.refundItems(manager, order.id, units(product.id, 3), 'damaged in transit');
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({
        id: order.id,
        status: 'paid',
        cancelledAt: null,
        paidKopecks: 100000,
        refundedKopecks: 30000,
        refund: { amountKopecks: 30000 },
      });
      expect(reply.body.items[0]).toMatchObject({ productId: product.id, quantity: 10, returnedQuantity: 3 });
      expect(reply.body.refund.refunds).toEqual([
        {
          refundId: expect.any(String),
          method: 'card',
          amountKopecks: 30000,
          currency: 'RUB',
        },
      ]);
      expect(reply.body.refundIds).toEqual([reply.body.refund.refunds[0].refundId]);

      expect(card.refunds).toEqual([
        { reference: paid.body.paymentId, amountKopecks: 30000, currency: 'RUB', reason: 'damaged in transit' },
      ]);
      expect(await rows('SELECT amount_kopecks, status, reason FROM refunds')).toEqual([
        { amount_kopecks: 30000, status: 'succeeded', reason: 'damaged in transit' },
      ]);
      expect(await env.stockOf(product.id)).toBe(stockAfterOrder(10) + 3);
      expect(await orderOf(customer, order.id)).toMatchObject({ status: 'paid', refundedKopecks: 30000 });
    });

    it('takes the discount of the order into account, down to the minor unit', async () => {
      const { manager, customer, product, order } = await setup(4999, 3, 'SALE20');
      expect(order.totalKopecks).toBe(11998);
      await env.pay(customer, order.id);

      const amounts: number[] = [];
      for (let i = 0; i < 3; i++) {
        const reply = await env.refundItems(manager, order.id, units(product.id, 1));
        expect(reply.status).toBe(200);
        amounts.push(reply.body.refund.amountKopecks);
      }
      expect(amounts).toEqual([4000, 3999, 3999]);
      expect(await rows('SELECT SUM(amount_kopecks)::int AS sum FROM refunds')).toEqual([{ sum: 11998 }]);
      expect(await env.stockOf(product.id)).toBe(50);
    });

    it('works on several different lines at once', async () => {
      const admin = await env.admin();
      const customer = await env.registerCustomer();
      const pen = await env.createProduct(admin, { stock: 10, priceKopecks: 20000 });
      const book = await env.createProduct(admin, { stock: 10, priceKopecks: 30000 });
      await env.addToCart(customer, pen.id, 2);
      await env.addToCart(customer, book.id, 1);
      const order = (await env.checkout(customer, 'SALE20')).body;
      expect(order.totalKopecks).toBe(56000); // 70000 minus 20%
      await env.pay(customer, order.id);
      const manager = await env.staff('manager');

      const reply = await env.refundItems(manager, order.id, [
        { productId: pen.id, quantity: 1 },
        { productId: book.id, quantity: 1 },
      ]);
      expect(reply.status).toBe(200);
      expect(reply.body.refund.amountKopecks).toBe(40000); // (20000 + 30000) minus 20%
      expect(await env.stockOf(pen.id)).toBe(9);
      expect(await env.stockOf(book.id)).toBe(10);
    });

    it('can be done several times, never beyond what was bought', async () => {
      const { manager, customer, product, order } = await setup(10000, 4);
      await env.pay(customer, order.id);

      expect((await env.refundItems(manager, order.id, units(product.id, 1))).status).toBe(200);
      expect((await env.refundItems(manager, order.id, units(product.id, 2))).status).toBe(200);

      const tooMany = await env.refundItems(manager, order.id, units(product.id, 2));
      expect(tooMany.status).toBe(409);
      expect(tooMany.body.error.code).toBe('return_exceeds_order');
      expect(card.refunds).toHaveLength(2);
      expect(await env.stockOf(product.id)).toBe(stockAfterOrder(4) + 3);

      expect((await env.refundItems(manager, order.id, units(product.id, 1))).status).toBe(200);
      const none = await env.refundItems(manager, order.id, units(product.id, 1));
      expect(none.status).toBe(409);
      expect(await rows('SELECT SUM(amount_kopecks)::int AS sum FROM refunds')).toEqual([{ sum: 40000 }]);
      expect(await orderOf(customer, order.id)).toMatchObject({ status: 'paid', refundedKopecks: 40000 });
    });

    it('refuses bad requests without touching anything', async () => {
      const { manager, customer, product, order } = await setup(10000, 4);
      await env.pay(customer, order.id);
      const cases: [unknown, string, number][] = [
        [undefined, 'invalid_items', 400],
        [[], 'invalid_items', 400],
        ['all', 'invalid_items', 400],
        [[{ quantity: 1 }], 'invalid_items', 400],
        [[{ productId: product.id, quantity: 0 }], 'invalid_quantity', 400],
        [[{ productId: product.id, quantity: '1' }], 'invalid_quantity', 400],
        [[{ productId: product.id, quantity: 5 }], 'return_exceeds_order', 409],
        [[{ productId: '00000000-0000-4000-8000-000000000000', quantity: 1 }], 'item_not_in_order', 400],
        [[{ productId: product.id, quantity: 1 }, { productId: product.id, quantity: 1 }], 'duplicate_item', 400],
      ];
      for (const [items, code, status] of cases) {
        const reply = await env.refundItems(manager, order.id, items);
        expect([reply.status, reply.body.error.code]).toEqual([status, code]);
      }
      for (const reason of [undefined, null, '', '   ', 5, 'x'.repeat(501)]) {
        const reply = await env.call('POST', `/orders/${order.id}/refund`, {
          token: manager.token,
          body: { items: units(product.id, 1), ...(reason === undefined ? {} : { reason }) },
        });
        expect([reply.status, reply.body.error.code]).toEqual([400, 'invalid_reason']);
      }
      expect(await rows('SELECT 1 FROM refunds')).toEqual([]);
      expect(card.refunds).toEqual([]);
      expect(await env.stockOf(product.id)).toBe(stockAfterOrder(4));
    });

    it('is refused for an order that is not fully paid or is cancelled', async () => {
      const { manager, customer, product, order } = await setup(10000, 4);
      const unpaid = await env.refundItems(manager, order.id, units(product.id, 1));
      expect(unpaid.status).toBe(409);
      expect(unpaid.body.error.code).toBe('order_not_paid');

      await env.payPart(customer, order.id, 10000);
      expect((await env.refundItems(manager, order.id, units(product.id, 1))).body.error.code).toBe('order_not_paid');

      await env.cancel(customer, order.id);
      const cancelled = await env.refundItems(manager, order.id, units(product.id, 1));
      expect(cancelled.status).toBe(409);
      expect(cancelled.body.error.code).toBe('order_cancelled');
      expect(await rows('SELECT amount_kopecks FROM refunds')).toEqual([{ amount_kopecks: 10000 }]); // the cancellation's only
    });

    it('is possible while the order is being assembled and after it was delivered', async () => {
      const { admin, manager, customer, product, order } = await setup(10000, 4);
      await env.pay(customer, order.id);
      await env.startAssembly(admin, order.id);
      expect((await env.refundItems(manager, order.id, units(product.id, 1))).status).toBe(200);
      await env.deliver(admin, order.id);
      const afterDelivery = await env.refundItems(manager, order.id, units(product.id, 1));
      expect(afterDelivery.status).toBe(200);
      expect(afterDelivery.body.status).toBe('delivered');
      expect(await env.stockOf(product.id)).toBe(stockAfterOrder(4) + 2);
    });
  });

  describe('an order paid with several payments', () => {
    /** 10 units at 10000: paid 40000 by card, then 60000 by PayPal. */
    async function mixed() {
      const ctx = await setup(10000, 10);
      const first = await env.payPart(ctx.customer, ctx.order.id, 40000, 'card');
      const second = await env.payPart(ctx.customer, ctx.order.id, 60000, 'paypal');
      return { ...ctx, cardPayment: first.body.paymentId as string, paypalPayment: second.body.paymentId as string };
    }

    it('spreads the refund over the payments, oldest first, never more than a payment took', async () => {
      const ctx = await mixed();
      const { manager, product, order } = ctx;

      const first = await env.refundItems(manager, order.id, units(product.id, 5));
      expect(first.status).toBe(200);
      expect(first.body.refund.amountKopecks).toBe(50000);
      expect(first.body.refund.refunds.map((r: { method: string; amountKopecks: number }) => [r.method, r.amountKopecks])).toEqual([
        ['card', 40000],
        ['paypal', 10000],
      ]);
      expect(card.refunds).toEqual([
        { reference: ctx.cardPayment, amountKopecks: 40000, currency: 'RUB', reason: 'item returned' },
      ]);
      expect(paypal.refunds).toHaveLength(1);
      expect(paypal.refunds[0]).toMatchObject({ amountKopecks: 10000, currency: 'RUB' });

      const second = await env.refundItems(manager, order.id, units(product.id, 3));
      expect(second.body.refund.refunds.map((r: { method: string; amountKopecks: number }) => [r.method, r.amountKopecks])).toEqual([
        ['paypal', 30000],
      ]);
      const third = await env.refundItems(manager, order.id, units(product.id, 2));
      expect(third.body.refund.amountKopecks).toBe(20000);
      expect(card.refunds).toHaveLength(1);
      expect(paypal.refunds.map((r) => r.amountKopecks)).toEqual([10000, 30000, 20000]);

      const perPayment = await rows(
        "SELECT payment_id, SUM(amount_kopecks)::int AS sum FROM refunds WHERE status = 'succeeded' GROUP BY payment_id ORDER BY sum",
      );
      expect(perPayment.map((r) => r.sum)).toEqual([40000, 60000]);
      expect(await orderOf(ctx.customer, order.id)).toMatchObject({ status: 'paid', refundedKopecks: 100000 });
      expect(await env.stockOf(product.id)).toBe(50);
    });

    it('shows support each payment with the parts refunded', async () => {
      const ctx = await mixed();
      await env.refundItems(ctx.manager, ctx.order.id, units(ctx.product.id, 5), 'wrong colour');
      const support = await env.staff('support');
      const card = await env.call('GET', `/payments/${ctx.cardPayment}`, { token: support.token });
      const pp = await env.call('GET', `/payments/${ctx.paypalPayment}`, { token: support.token });
      expect(card.body.refunds).toEqual([expect.objectContaining({ amountKopecks: 40000, status: 'succeeded', reason: 'wrong colour' })]);
      expect(pp.body.refunds).toEqual([expect.objectContaining({ amountKopecks: 10000, status: 'succeeded', reason: 'wrong colour' })]);
    });

    it('when a provider refuses halfway, nothing is registered and asking again returns only what is missing', async () => {
      const ctx = await mixed();
      const { manager, product, order, customer } = ctx;
      paypal.refundsFail = true;

      const failed = await env.refundItems(manager, order.id, units(product.id, 5));
      expect(failed.status).toBe(502);
      expect(failed.body.error).toMatchObject({ code: 'refund_failed', reason: 'paypal_unavailable' });
      expect(failed.body.order).toMatchObject({ refundedKopecks: 0, refundIds: [] });
      expect(await orderOf(customer, order.id)).toMatchObject({ status: 'paid', refundedKopecks: 0 });
      expect(await env.stockOf(product.id)).toBe(stockAfterOrder(10));
      expect(card.refunds).toHaveLength(1); // the card part did go through at the provider

      paypal.refundsFail = false;
      const retry = await env.refundItems(manager, order.id, units(product.id, 5));
      expect(retry.status).toBe(200);
      expect(card.refunds).toHaveLength(1); // not returned twice
      expect(paypal.refunds.map((r) => r.amountKopecks)).toEqual([10000, 10000]);
      expect(retry.body).toMatchObject({ refundedKopecks: 50000 });
      expect(retry.body.refundIds).toHaveLength(2);
      expect(retry.body.refund.amountKopecks).toBe(50000);
      expect(await rows("SELECT SUM(amount_kopecks)::int AS sum FROM refunds WHERE status = 'succeeded'")).toEqual([{ sum: 50000 }]);
      expect(await env.stockOf(product.id)).toBe(stockAfterOrder(10) + 5);
    });
  });

  describe('a single payment whose provider refuses', () => {
    it('leaves the order and the stock as they were, and a retry works', async () => {
      const { manager, customer, product, order } = await setup(10000, 4);
      await env.pay(customer, order.id);
      card.refundsFail = true;

      const failed = await env.refundItems(manager, order.id, units(product.id, 2));
      expect(failed.status).toBe(502);
      expect(failed.body.error.code).toBe('refund_failed');
      expect(await env.stockOf(product.id)).toBe(stockAfterOrder(4));
      expect((await orderOf(customer, order.id)).items[0].returnedQuantity).toBe(0);
      expect(await rows('SELECT status FROM refunds')).toEqual([{ status: 'failed' }]);

      card.refundsFail = false;
      const retry = await env.refundItems(manager, order.id, units(product.id, 2));
      expect(retry.status).toBe(200);
      expect(retry.body.refund.amountKopecks).toBe(20000);
      expect(await env.stockOf(product.id)).toBe(stockAfterOrder(4) + 2);
    });
  });

  describe('together with cancelling', () => {
    it('cancelling afterwards returns the rest of the money and puts back only the remaining units', async () => {
      const { manager, customer, product, order } = await setup(10000, 10);
      await env.pay(customer, order.id);
      const partial = await env.refundItems(manager, order.id, units(product.id, 4));
      mailer.sent.length = 0;

      const cancelled = await env.cancel(customer, order.id, 'changed my mind');
      expect(cancelled.status).toBe(200);
      expect(cancelled.body).toMatchObject({ status: 'cancelled', paidKopecks: 100000, refundedKopecks: 100000 });
      expect(cancelled.body.refundIds).toHaveLength(2);
      expect(cancelled.body.refundIds).toContain(partial.body.refund.refunds[0].refundId);
      expect(card.refunds.map((r) => r.amountKopecks)).toEqual([40000, 60000]);
      expect(await env.stockOf(product.id)).toBe(50); // 4 back by the refund, 6 by the cancellation, none twice

      expect(mailer.sent).toHaveLength(1);
      expect(mailer.sent[0].body).toContain('600.00');
      expect(mailer.sent[0].body).not.toContain('400.00');
      expect(mailer.sent[0].body.match(/will be returned/g)).toHaveLength(1);
    });

    it('cancelling after everything was refunded returns no more money', async () => {
      const { manager, customer, product, order } = await setup(10000, 3);
      await env.pay(customer, order.id);
      await env.refundItems(manager, order.id, units(product.id, 3));

      const cancelled = await env.cancel(customer, order.id, 'changed my mind');
      expect(cancelled.status).toBe(200);
      expect(cancelled.body).toMatchObject({ status: 'cancelled', refundedKopecks: 30000 });
      expect(card.refunds).toHaveLength(1);
      expect(await rows('SELECT 1 FROM refunds')).toHaveLength(1);
      expect(await env.stockOf(product.id)).toBe(50);
      expect(mailer.sent).toHaveLength(1);
      expect(mailer.sent[0].body).not.toContain('returned');
    });

    it('stays consistent when two refunds of the same units race', async () => {
      for (let round = 0; round < 3; round++) {
        const { manager, admin, customer, product, order } = await setup(10000, 2);
        await env.pay(customer, order.id);
        const replies = await Promise.all([
          env.refundItems(manager, order.id, units(product.id, 2)),
          env.refundItems(admin, order.id, units(product.id, 2)),
        ]);
        expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
        expect(await rows('SELECT SUM(amount_kopecks)::int AS sum FROM refunds WHERE order_id = $1', [order.id])).toEqual([{ sum: 20000 }]);
        expect(await orderOf(customer, order.id)).toMatchObject({ refundedKopecks: 20000 });
      }
    });

    it('stays consistent when a refund and a cancellation race', async () => {
      for (let round = 0; round < 3; round++) {
        const { manager, customer, product, order } = await setup(10000, 4);
        await env.pay(customer, order.id);
        const [refund, cancel] = await Promise.all([
          env.refundItems(manager, order.id, units(product.id, 4)),
          env.cancel(customer, order.id),
        ]);
        const state = await orderOf(customer, order.id);
        // whichever came first, the customer got exactly what they paid, once, and the stock is whole again
        expect(
          await rows("SELECT SUM(amount_kopecks)::int AS sum FROM refunds WHERE status = 'succeeded' AND order_id = $1", [order.id]),
        ).toEqual([{ sum: 40000 }]);
        expect(await env.stockOf(product.id)).toBe(50);
        if (refund.status === 200 && cancel.status === 200) {
          expect(state.status).toBe('cancelled');
        } else {
          expect([refund.status, cancel.status].sort()).toEqual([200, 409]);
        }
      }
    });
  });
});
