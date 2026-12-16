import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { STUB_CARDS } from '../src/payment/gateway';
import {
  TestContext,
  addToCart,
  address,
  bearer,
  card,
  createAdmin,
  createProduct,
  createStaff,
  postOrder,
  registerCustomer,
  resetData,
  setupTestContext,
  stockOf,
} from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setupTestContext();
});

afterAll(async () => {
  await ctx.pool.end();
});

beforeEach(async () => {
  await resetData(ctx.pool);
  ctx.notifier.clear();
  vi.restoreAllMocks();
});

const REASON = 'Damaged in transit';

interface Line {
  priceMinor: number;
  quantity: number;
}

/** A pending order with one product per line (stock 10 each), optionally with a promo code. */
async function orderOf(lines: Line[], opts: { promoCode?: string; region?: string } = {}) {
  const admin = await createAdmin(ctx);
  const customer = await registerCustomer(ctx.app);
  const products = [];
  for (const [i, l] of lines.entries()) {
    const p = await createProduct(ctx.app, admin.token, { name: `Item ${i + 1}`, priceMinor: l.priceMinor, stock: 10 });
    await addToCart(ctx.app, customer.token, p.id, l.quantity);
    products.push(p);
  }
  const res = await postOrder(ctx.app, customer.token, {
    promoCode: opts.promoCode,
    deliveryAddress: address(opts.region),
  }).expect(201);
  const manager = await createStaff(ctx, 'manager');
  return { admin, manager, customer, products, order: res.body.order as { id: number; totalMinor: number; subtotalMinor: number } };
}

const payByCard = (orderId: number, token: string, amountMinor?: number, number: string = STUB_CARDS.success) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'card', card: card(number), amountMinor }).expect(200);

async function payByPayPal(orderId: number, token: string, amountMinor?: number) {
  const start = await request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'paypal', amountMinor }).expect(201);
  ctx.paypal.approve(start.body.payment.providerOrderId);
  return request(ctx.app).post(`/orders/${orderId}/paypal/capture`).set(bearer(token)).expect(200);
}

const refundItems = (orderId: number, token: string, items: Array<{ productId: number; quantity: number }>, reason = REASON) =>
  request(ctx.app).post(`/orders/${orderId}/item-refunds`).set(bearer(token)).send({ items, reason });

const getOrder = async (orderId: number, token: string) =>
  (await request(ctx.app).get(`/orders/${orderId}`).set(bearer(token)).expect(200)).body.order;

describe('refunding part of the items', () => {
  it('a manager refunds some items with the order discount applied; the order stays paid', async () => {
    // 3 × 100.00 + 2 × 50.00 = 400.00, SALE20 → 320.00
    const { manager, customer, products, order } = await orderOf([{ priceMinor: 10000, quantity: 3 }, { priceMinor: 5000, quantity: 2 }], {
      promoCode: 'SALE20',
    });
    expect(order.totalMinor).toBe(32000);
    const payment = (await payByCard(order.id, customer.token)).body.payment;

    const res = await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(201);
    expect(res.body.itemRefund).toMatchObject({
      status: 'completed',
      amountMinor: 8000,
      outstandingMinor: 0,
      currency: 'RUB',
      reason: REASON,
      createdBy: manager.user.id,
      lines: [{ productId: products[0].id, name: 'Item 1', quantity: 1, amountMinor: 8000 }],
      refunds: [expect.objectContaining({ paymentId: payment.id, method: 'card', amountMinor: 8000, status: 'succeeded', reason: REASON })],
    });
    expect(res.body.order).toMatchObject({ status: 'paid', paidMinor: 32000, refundedMinor: 8000 });
    expect(res.body.order.items.find((i: { productId: number }) => i.productId === products[0].id)).toMatchObject({
      quantity: 3,
      refundedQuantity: 1,
    });
    expect(await stockOf(ctx.app, products[0].id)).toBe(8);
    expect(await stockOf(ctx.app, products[1].id)).toBe(8);
    expect(ctx.cardGateway.refundedAmount(payment.transactionId)).toBe(8000);
    expect(ctx.cardGateway.getRefundReason(payment.transactionId)).toBe(REASON);

    expect(ctx.notifier.sent).toHaveLength(1);
    expect(ctx.notifier.sent[0]).toMatchObject({ to: customer.user.email, kind: 'order_items_refunded' });
    expect(ctx.notifier.sent[0].body).toContain('Item 1 × 1: 80.00 ₽');
    expect(ctx.notifier.sent[0].body).toContain(`Причина: ${REASON}`);
    expect(ctx.notifier.sent[0].body).toContain('Деньги (80.00 ₽) возвращены на банковскую карту.');

    // The customer sees the item refund with its payment part.
    const seen = await getOrder(order.id, customer.token);
    expect(seen.itemRefunds).toHaveLength(1);
    expect(seen.itemRefunds[0].refunds).toHaveLength(1);
    expect(seen.payments[0]).toMatchObject({ amountMinor: 32000, refundedMinor: 8000 });
  });

  it('several refunds add up to exactly the order total, never more', async () => {
    // 3 × 333.33 + 100.01 = 1100.00, SALE20 → 880.00: shares do not divide evenly.
    const { admin, customer, products, order } = await orderOf([{ priceMinor: 33333, quantity: 3 }, { priceMinor: 10001, quantity: 1 }], {
      promoCode: 'SALE20',
    });
    expect(order.totalMinor).toBe(88000);
    await payByCard(order.id, customer.token);

    const amounts: number[] = [];
    for (let i = 0; i < 3; i++) {
      amounts.push((await refundItems(order.id, admin.token, [{ productId: products[0].id, quantity: 1 }]).expect(201)).body.itemRefund.amountMinor);
    }
    amounts.push((await refundItems(order.id, admin.token, [{ productId: products[1].id, quantity: 1 }]).expect(201)).body.itemRefund.amountMinor);
    expect(amounts).toEqual([26666, 26666, 26667, 8001]);
    expect(amounts.reduce((a, b) => a + b, 0)).toBe(88000);

    const after = await getOrder(order.id, customer.token);
    expect(after).toMatchObject({ status: 'paid', refundedMinor: 88000, paidMinor: 88000 });
    expect(after.itemRefunds).toHaveLength(4);

    const more = await refundItems(order.id, admin.token, [{ productId: products[0].id, quantity: 1 }]).expect(409);
    expect(more.body.error).toMatchObject({
      code: 'refund_quantity_exceeded',
      details: [{ productId: products[0].id, requested: 1, available: 0 }],
    });
  });

  it('a volume discount is applied the same way', async () => {
    // 2 × 3000.00 = 6000.00 > 5000 → 10% off → 5400.00
    const { manager, customer, products, order } = await orderOf([{ priceMinor: 300000, quantity: 2 }]);
    expect(order.totalMinor).toBe(540000);
    await payByCard(order.id, customer.token);
    const res = await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(201);
    expect(res.body.itemRefund.amountMinor).toBe(270000);
  });

  it('a refund is spread over the order’s payments, oldest first', async () => {
    const { manager, customer, products, order } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    const cardPart = (await payByCard(order.id, customer.token, 10000)).body.payment;
    const paypalPart = (await payByPayPal(order.id, customer.token)).body.payment;

    const res = await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(201);
    expect(res.body.itemRefund.refunds.map((r: { method: string; amountMinor: number }) => `${r.method}:${r.amountMinor}`)).toEqual([
      'card:10000',
      'paypal:5000',
    ]);
    expect(ctx.cardGateway.refundedAmount(cardPart.transactionId)).toBe(10000);
    expect(ctx.paypal.refundedAmount(paypalPart.transactionId)).toBe(5000);
    expect(ctx.notifier.sent[0].body).toContain('Деньги (100.00 ₽) возвращены на банковскую карту.');
    expect(ctx.notifier.sent[0].body).toContain('Деньги (50.00 ₽) возвращены на PayPal.');

    // Cancelling afterwards refunds only what is left and restocks only the remaining unit.
    const cancel = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: 'No longer needed' }).expect(200);
    expect(cancel.body.refunds).toEqual([expect.objectContaining({ method: 'paypal', amountMinor: 15000, paymentId: paypalPart.id })]);
    expect(cancel.body.order).toMatchObject({ status: 'cancelled', refundedMinor: 30000 });
    expect(ctx.paypal.isRefunded(paypalPart.transactionId)).toBe(true);
    expect(await stockOf(ctx.app, products[0].id)).toBe(10);
  });

  it('a delivered order can have items refunded (it cannot be cancelled)', async () => {
    const { admin, customer, products, order } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    await payByCard(order.id, customer.token);
    await request(ctx.app).post(`/orders/${order.id}/deliver`).set(bearer(admin.token)).expect(200);
    const res = await refundItems(order.id, admin.token, [{ productId: products[0].id, quantity: 2 }]).expect(201);
    expect(res.body.order).toMatchObject({ status: 'delivered', refundedMinor: 30000 });
    expect(await stockOf(ctx.app, products[0].id)).toBe(10);
  });
});

describe('who may refund items', () => {
  it('only a manager or an admin of the order’s region', async () => {
    const { customer, products, order } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    await payByCard(order.id, customer.token);
    const items = [{ productId: products[0].id, quantity: 1 }];

    expect((await refundItems(order.id, customer.token, items).expect(403)).body.error.code).toBe('forbidden');
    const support = await createStaff(ctx, 'support');
    await refundItems(order.id, support.token, items).expect(403);
    const otherManager = await createStaff(ctx, 'manager', undefined, 'RU-SPE');
    await refundItems(order.id, otherManager.token, items).expect(404);
    const otherAdmin = await createAdmin(ctx, undefined, 'RU-SPE');
    await refundItems(order.id, otherAdmin.token, items).expect(404);
    const stranger = await registerCustomer(ctx.app);
    await refundItems(order.id, stranger.token, items).expect(404);

    expect(await stockOf(ctx.app, products[0].id)).toBe(8);
    expect((await getOrder(order.id, customer.token)).refundedMinor).toBe(0);
  });

  it('a manager sees item refunds in the order but not their payment parts', async () => {
    const { manager, customer, products, order } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    await payByCard(order.id, customer.token);
    await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(201);
    const seen = await getOrder(order.id, manager.token);
    expect(seen.itemRefunds).toEqual([expect.objectContaining({ amountMinor: 15000, status: 'completed' })]);
    expect(seen.itemRefunds[0].refunds).toBeUndefined();
    expect(seen.payments).toBeUndefined();
  });
});

describe('validation and order state', () => {
  it('refuses unpaid and cancelled orders', async () => {
    const { manager, products, order, customer } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    expect((await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(409)).body.error.code).toBe(
      'order_not_paid',
    );
    await payByCard(order.id, customer.token, 10000); // partly paid is still unpaid
    await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(409);
    await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: 'x' }).expect(200);
    expect((await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(409)).body.error.code).toBe(
      'order_cancelled',
    );
  });

  it('refuses bad item lists', async () => {
    const { manager, customer, products, order } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    await payByCard(order.id, customer.token);
    const id = products[0].id;
    await refundItems(order.id, manager.token, []).expect(400);
    await refundItems(order.id, manager.token, [{ productId: id, quantity: 0 }]).expect(400);
    await refundItems(order.id, manager.token, [{ productId: id, quantity: 1 }], '  ').expect(400);
    await refundItems(order.id, manager.token, [{ productId: id, quantity: 1 }, { productId: id, quantity: 1 }]).expect(400);
    const unknown = await refundItems(order.id, manager.token, [{ productId: 9999, quantity: 1 }]).expect(422);
    expect(unknown.body.error).toMatchObject({ code: 'item_not_in_order', details: { productIds: [9999] } });
    await refundItems(order.id, manager.token, [{ productId: id, quantity: 3 }]).expect(409);
    expect(await stockOf(ctx.app, id)).toBe(8);
  });

  it('parallel refunds of the last units: only one goes through', async () => {
    const { manager, admin, customer, products, order } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    await payByCard(order.id, customer.token);
    const items = [{ productId: products[0].id, quantity: 2 }];
    const results = await Promise.all([refundItems(order.id, manager.token, items), refundItems(order.id, admin.token, items)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await getOrder(order.id, customer.token)).refundedMinor).toBe(30000);
    expect(await stockOf(ctx.app, products[0].id)).toBe(10);
  });

  it('the database refuses refunding more than was paid or more units than ordered', async () => {
    const { customer, order } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    await payByCard(order.id, customer.token);
    await expect(ctx.pool.query('UPDATE orders SET refunded_minor = paid_minor + 1 WHERE id = $1', [order.id])).rejects.toThrow(
      /orders_refunded_check/,
    );
    await expect(ctx.pool.query('UPDATE payments SET refunded_minor = amount_minor + 1 WHERE order_id = $1', [order.id])).rejects.toThrow(
      /payments_refunded_check/,
    );
    await expect(
      ctx.pool.query('UPDATE order_items SET refunded_quantity = quantity + 1 WHERE order_id = $1', [order.id]),
    ).rejects.toThrow(/order_items_refunded_check/);
  });
});

describe('when a provider refuses', () => {
  it('nothing changes if no money went back', async () => {
    const { manager, customer, products, order } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    await payByCard(order.id, customer.token, undefined, STUB_CARDS.refundFails);
    const res = await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(409);
    expect(res.body.error).toMatchObject({
      code: 'refund_failed',
      details: { reason: 'refund_not_possible', itemRefund: { status: 'failed', outstandingMinor: 0 } },
    });
    const after = await getOrder(order.id, customer.token);
    expect(after).toMatchObject({ status: 'paid', refundedMinor: 0 });
    expect(after.items[0].refundedQuantity).toBe(0);
    expect(after.itemRefunds).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(await stockOf(ctx.app, products[0].id)).toBe(8);
    expect(ctx.notifier.sent).toEqual([]);
  });

  it('a refused part is taken from another payment', async () => {
    const { manager, customer, products, order } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    await payByCard(order.id, customer.token, 10000, STUB_CARDS.refundFails);
    const paypalPart = (await payByPayPal(order.id, customer.token)).body.payment;
    const res = await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(201);
    expect(res.body.itemRefund.refunds.map((r: { method: string; status: string; amountMinor: number }) => `${r.method}:${r.status}:${r.amountMinor}`)).toEqual([
      'card:failed:10000',
      'paypal:succeeded:15000',
    ]);
    expect(ctx.paypal.refundedAmount(paypalPart.transactionId)).toBe(15000);
  });

  it('when only part of the money went back the refund stays partial until retried', async () => {
    const { manager, customer, products, order } = await orderOf([{ priceMinor: 15000, quantity: 2 }]);
    const cardPart = (await payByCard(order.id, customer.token, 20000)).body.payment;
    await payByPayPal(order.id, customer.token);

    vi.spyOn(ctx.cardGateway, 'refund').mockResolvedValueOnce({ status: 'failed', reason: 'gateway_unavailable' });
    const res = await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(409);
    expect(res.body.error).toMatchObject({
      code: 'refund_failed',
      details: { reason: 'gateway_unavailable', itemRefund: { status: 'partial', amountMinor: 15000, outstandingMinor: 5000 } },
    });
    const itemRefundId = res.body.error.details.itemRefund.id;
    // The items count as returned; 100.00 went back through PayPal.
    expect(await stockOf(ctx.app, products[0].id)).toBe(9);
    const mid = await getOrder(order.id, customer.token);
    expect(mid).toMatchObject({ refundedMinor: 10000 });
    expect(mid.items[0].refundedQuantity).toBe(1);
    expect(ctx.notifier.sent).toEqual([]);

    // Until it is finished, no new item refund and no cancellation.
    expect((await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(409)).body.error.code).toBe(
      'item_refund_incomplete',
    );
    const cancel = await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).send({ reason: 'x' }).expect(409);
    expect(cancel.body.error.code).toBe('item_refund_incomplete');

    const retry = await request(ctx.app).post(`/orders/${order.id}/item-refunds/${itemRefundId}/retry`).set(bearer(manager.token)).expect(200);
    expect(retry.body.itemRefund).toMatchObject({ status: 'completed', outstandingMinor: 0 });
    expect(retry.body.order.refundedMinor).toBe(15000);
    expect(ctx.cardGateway.refundedAmount(cardPart.transactionId)).toBe(5000);
    expect(await stockOf(ctx.app, products[0].id)).toBe(9);
    expect(ctx.notifier.sent).toHaveLength(1);
    expect(ctx.notifier.sent[0].kind).toBe('order_items_refunded');

    await request(ctx.app).post(`/orders/${order.id}/item-refunds/${itemRefundId}/retry`).set(bearer(manager.token)).expect(409);
    await request(ctx.app).post(`/orders/${order.id}/item-refunds/9999/retry`).set(bearer(manager.token)).expect(404);
    await refundItems(order.id, manager.token, [{ productId: products[0].id, quantity: 1 }]).expect(201);
  });
});
