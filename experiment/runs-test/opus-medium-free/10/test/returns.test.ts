import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StubPaymentGateway } from '../src/payment';
import { PayPalApiError, StubPayPalClient } from '../src/paypal';
import { migrate } from '../src/db';
import { discountedLineTotals, lineRefundAmount } from '../src/pricing';
import { ADDRESS, addressIn, bearer, createProduct, loginAdmin, loginAs, PUBLIC_BASE_URL, registerCustomer, setupTestApp, stockOf, VALID_CARD } from './helpers';

const cardGateway = new StubPaymentGateway();
const paypal = new StubPayPalClient(PUBLIC_BASE_URL);
const ctx = setupTestApp({ paymentGateway: cardGateway, paypalClient: paypal });

afterEach(() => {
  vi.restoreAllMocks();
});

const post = (path: string, token: string, body: object = {}) => request(ctx.app).post(path).set(bearer(token)).send(body);
const get = (path: string, token: string) => request(ctx.app).get(path).set(bearer(token));

/**
 * Order with SALE20: A 333.33 ₽ × 1 + B 100.00 ₽ × 3 = 633.33 ₽, discount 126.66 ₽, total 506.67 ₽.
 * Discounted line totals: A 266.67 ₽, B 240.00 ₽.
 */
async function discountedOrder(opts: { pay?: 'card' | 'none'; region?: string } = {}) {
  const admin = await loginAdmin(ctx);
  const a = await createProduct(ctx, admin.token, { name: 'A', priceKopecks: 333_33, stock: 10 });
  const b = await createProduct(ctx, admin.token, { name: 'B', priceKopecks: 100_00, stock: 10 });
  const buyer = await registerCustomer(ctx);
  await post('/cart/items', buyer.token, { productId: a.id, quantity: 1 });
  await post('/cart/items', buyer.token, { productId: b.id, quantity: 3 });
  const order = (await post('/orders', buyer.token, {
    shippingAddress: opts.region ? addressIn(opts.region) : ADDRESS,
    promoCode: 'SALE20',
  })).body.order;
  expect(order.totalKopecks).toBe(506_67);
  if (opts.pay !== 'none') expect((await post(`/orders/${order.id}/pay`, buyer.token, VALID_CARD)).status).toBe(200);
  const manager = await loginAs(ctx, 'manager');
  return { admin, manager, buyer, a, b, orderId: order.id as number };
}

const returnItems = (orderId: number, token: string, items: object[], reason = 'Брак') =>
  post(`/orders/${orderId}/returns`, token, { items, reason });

describe('discount allocation (unit)', () => {
  it('spreads the discount over lines so line totals add up to the order total', () => {
    expect(discountedLineTotals([333_33, 300_00], 633_33, 506_67)).toEqual([266_67, 240_00]);
    expect(discountedLineTotals([100, 100, 100], 300, 200)).toEqual([67, 67, 66]);
    expect(discountedLineTotals([0, 0], 0, 0)).toEqual([0, 0]);
    const big = discountedLineTotals([1e15, 3e15], 4e15, 3.6e15);
    expect(big).toEqual([0.9e15, 2.7e15]);
  });

  it('returning a line unit by unit refunds exactly its discounted total', () => {
    const steps = [0, 1, 2].map((before) => lineRefundAmount(240_01, 3, before, 1));
    expect(steps).toEqual([80_00, 80_00, 80_01]);
    expect(lineRefundAmount(240_01, 3, 0, 3)).toBe(240_01);
  });
});

describe('partial refund of a paid order', () => {
  it('manager refunds some items with the order discount applied; the order stays paid, items go back to stock', async () => {
    const { manager, buyer, b, orderId } = await discountedOrder();
    const spy = vi.spyOn(cardGateway, 'refund');
    expect(await stockOf(ctx, b.id)).toBe(7);

    const res = await returnItems(orderId, manager.token, [{ productId: b.id, quantity: 1 }], 'Повреждена упаковка');
    expect(res.status).toBe(201);
    expect(res.body.return).toMatchObject({
      status: 'completed',
      amountKopecks: 80_00, // 100 ₽ − 20%
      refundedKopecks: 80_00,
      currency: 'RUB',
      reason: 'Повреждена упаковка',
      items: [{ productId: b.id, name: 'B', quantity: 1, amountKopecks: 80_00 }],
      createdBy: manager.id,
    });
    expect(res.body.order).toMatchObject({ status: 'paid', refundedKopecks: 80_00, paidKopecks: 506_67 });
    expect(res.body.order.items.find((i: { productId: number }) => i.productId === b.id).returnedQuantity).toBe(1);
    expect(await stockOf(ctx, b.id)).toBe(8);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toMatchObject({ amountKopecks: 80_00, currency: 'RUB', reason: 'Повреждена упаковка' });

    const n = ctx.notifier.sent.at(-1)!;
    expect(n).toMatchObject({ type: 'order_refunded', userId: buyer.id });
    expect(n.body).toContain('80.00 ₽');
    expect(n.body).toContain('Повреждена упаковка');
    expect(n.body).toContain('B × 1');

    // The buyer sees the return on their order.
    const list = await get(`/orders/${orderId}/returns`, buyer.token);
    expect(list.status).toBe(200);
    expect(list.body.returns).toHaveLength(1);
  });

  it('several returns add up to exactly what was paid, never more', async () => {
    const { admin, a, b, orderId } = await discountedOrder();
    const amounts: number[] = [];
    for (const items of [
      [{ productId: b.id, quantity: 1 }],
      [{ productId: b.id, quantity: 1 }],
      [{ productId: a.id, quantity: 1 }, { productId: b.id, quantity: 1 }],
    ]) {
      const res = await returnItems(orderId, admin.token, items);
      expect(res.status).toBe(201);
      amounts.push(res.body.return.amountKopecks);
    }
    expect(amounts).toEqual([80_00, 80_00, 266_67 + 80_00]);
    expect(amounts.reduce((s, x) => s + x, 0)).toBe(506_67);

    const order = (await get(`/orders/${orderId}`, admin.token)).body.order;
    expect(order).toMatchObject({ status: 'paid', refundedKopecks: 506_67 });
    expect(await stockOf(ctx, a.id)).toBe(10);
    expect(await stockOf(ctx, b.id)).toBe(10);

    const again = await returnItems(orderId, admin.token, [{ productId: b.id, quantity: 1 }]);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('return_exceeds_quantity');
  });

  it('refuses to return more units than are left on a line', async () => {
    const { manager, b, orderId } = await discountedOrder();
    expect((await returnItems(orderId, manager.token, [{ productId: b.id, quantity: 2 }])).status).toBe(201);
    const res = await returnItems(orderId, manager.token, [{ productId: b.id, quantity: 2 }]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('return_exceeds_quantity');
    expect(await stockOf(ctx, b.id)).toBe(9);
  });

  it('delivered orders can be partially refunded', async () => {
    const { admin, a, orderId } = await discountedOrder();
    expect((await post(`/orders/${orderId}/deliver`, admin.token)).status).toBe(200);
    const res = await returnItems(orderId, admin.token, [{ productId: a.id, quantity: 1 }]);
    expect(res.status).toBe(201);
    expect(res.body.return.amountKopecks).toBe(266_67);
    expect(res.body.order.status).toBe('delivered');
  });

  it('validates the request', async () => {
    const { manager, b, orderId } = await discountedOrder();
    const other = await createProduct(ctx, (await loginAdmin(ctx)).token, { priceKopecks: 100_00, stock: 1 });
    expect((await returnItems(orderId, manager.token, [])).status).toBe(400);
    expect((await post(`/orders/${orderId}/returns`, manager.token, { reason: 'Брак' })).status).toBe(400);
    expect((await returnItems(orderId, manager.token, [{ productId: b.id, quantity: 0 }])).status).toBe(400);
    expect((await post(`/orders/${orderId}/returns`, manager.token, { items: [{ productId: b.id, quantity: 1 }] })).status).toBe(400);
    const dup = await returnItems(orderId, manager.token, [{ productId: b.id, quantity: 1 }, { productId: b.id, quantity: 1 }]);
    expect(dup.status).toBe(400);
    const foreign = await returnItems(orderId, manager.token, [{ productId: other.id, quantity: 1 }]);
    expect(foreign.status).toBe(400);
    expect(foreign.body.error.code).toBe('item_not_in_order');
    expect((await get(`/orders/${orderId}`, manager.token)).body.order.refundedKopecks).toBe(0);
  });
});

describe('who may refund and when', () => {
  it('only managers and admins of the order region; not the buyer, not support', async () => {
    const { buyer, b, orderId } = await discountedOrder();
    const support = await loginAs(ctx, 'support');
    const spbManager = await loginAs(ctx, 'manager', 'SPB');
    const item = [{ productId: b.id, quantity: 1 }];
    expect((await returnItems(orderId, buyer.token, item)).status).toBe(403);
    expect((await returnItems(orderId, support.token, item)).status).toBe(403);
    expect((await returnItems(orderId, spbManager.token, item)).status).toBe(404);
    expect((await returnItems(orderId, (await loginAdmin(ctx, 'SPB')).token, item)).status).toBe(404);
    expect(await stockOf(ctx, b.id)).toBe(7);
  });

  it('pending and cancelled orders cannot be partially refunded', async () => {
    const { manager, buyer, b, orderId } = await discountedOrder({ pay: 'none' });
    const item = [{ productId: b.id, quantity: 1 }];
    const pending = await returnItems(orderId, manager.token, item);
    expect(pending.status).toBe(409);
    expect(pending.body.error.code).toBe('invalid_status');
    await post(`/orders/${orderId}/cancel`, buyer.token, { reason: 'Передумал' });
    expect((await returnItems(orderId, manager.token, item)).status).toBe(409);
  });
});

describe('several payments', () => {
  it('the refund is split over the payments, each through its own provider', async () => {
    const { buyer, manager, a, b, orderId } = await discountedOrder({ pay: 'none' });
    // 100 ₽ by card, the rest (406.67 ₽) by PayPal.
    expect((await post(`/orders/${orderId}/pay`, buyer.token, { ...VALID_CARD, amountKopecks: 100_00 })).status).toBe(200);
    const start = await post(`/orders/${orderId}/pay`, buyer.token, { method: 'paypal' });
    await request(ctx.app).get(start.body.payment.approveUrl.replace(PUBLIC_BASE_URL, ''));
    const cap = await post(`/orders/${orderId}/pay/paypal/capture`, buyer.token, { paypalOrderId: start.body.payment.paypalOrderId });
    expect(cap.body.order.status).toBe('paid');

    const cardSpy = vi.spyOn(cardGateway, 'refund');
    const paypalSpy = vi.spyOn(paypal, 'refundCapture');
    // 266.67 ₽ (A) + 80.00 ₽ (one B) = 346.67 ₽: 100 ₽ from the card, 246.67 ₽ from PayPal.
    const res = await returnItems(orderId, manager.token, [{ productId: a.id, quantity: 1 }, { productId: b.id, quantity: 1 }]);
    expect(res.status).toBe(201);
    expect(res.body.return.amountKopecks).toBe(346_67);
    expect(res.body.return.refunds).toEqual([
      expect.objectContaining({ method: 'card', status: 'succeeded', amountKopecks: 100_00 }),
      expect.objectContaining({ method: 'paypal', status: 'succeeded', amountKopecks: 246_67 }),
    ]);
    expect(cardSpy.mock.calls[0][0].amountKopecks).toBe(100_00);
    expect(paypalSpy.mock.calls[0][1].amount.value).toBe('246.67');

    // Second return: the card is exhausted, PayPal pays the rest.
    const second = await returnItems(orderId, manager.token, [{ productId: b.id, quantity: 2 }]);
    expect(second.body.return.refunds).toEqual([expect.objectContaining({ method: 'paypal', amountKopecks: 160_00 })]);
    expect(second.body.order.refundedKopecks).toBe(506_67);

    const payments = (await get(`/orders/${orderId}/payments`, buyer.token)).body.payments as Array<{
      method: string;
      refunds: { amountKopecks: number }[];
    }>;
    const paypalPayment = payments.find((p) => p.method === 'paypal')!;
    expect(paypalPayment.refunds.map((r) => r.amountKopecks)).toEqual([246_67, 160_00]);
  });

  it('a provider failure keeps the return as failed; retry refunds the rest', async () => {
    const { buyer, manager, a, orderId } = await discountedOrder({ pay: 'none' });
    await post(`/orders/${orderId}/pay`, buyer.token, { ...VALID_CARD, amountKopecks: 100_00 });
    const start = await post(`/orders/${orderId}/pay`, buyer.token, { method: 'paypal' });
    await request(ctx.app).get(start.body.payment.approveUrl.replace(PUBLIC_BASE_URL, ''));
    await post(`/orders/${orderId}/pay/paypal/capture`, buyer.token, { paypalOrderId: start.body.payment.paypalOrderId });

    vi.spyOn(paypal, 'refundCapture').mockRejectedValueOnce(
      new PayPalApiError(503, 'SERVICE_UNAVAILABLE', [{ issue: 'INTERNAL_SERVICE_ERROR' }]),
    );
    const res = await returnItems(orderId, manager.token, [{ productId: a.id, quantity: 1 }]);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('refund_failed');
    const returnId = res.body.error.returnId as number;
    expect(returnId).toBeGreaterThan(0);

    const [failed] = (await get(`/orders/${orderId}/returns`, manager.token)).body.returns;
    expect(failed).toMatchObject({ id: returnId, status: 'failed', amountKopecks: 266_67, refundedKopecks: 100_00 });
    expect(await stockOf(ctx, a.id)).toBe(10); // items are back anyway
    // Only the card part has reached the buyer so far.
    expect((await get(`/orders/${orderId}`, manager.token)).body.order.refundedKopecks).toBe(100_00);

    const retry = await post(`/orders/${orderId}/returns/${returnId}/retry`, manager.token);
    expect(retry.status).toBe(200);
    expect(retry.body.return).toMatchObject({ status: 'completed', refundedKopecks: 266_67 });
    expect(retry.body.order.refundedKopecks).toBe(266_67);
    expect((await post(`/orders/${orderId}/returns/${returnId}/retry`, manager.token)).status).toBe(409);
  });
});

describe('cancelling after a partial refund', () => {
  it('refunds only what is left and restocks only items not yet returned', async () => {
    const { buyer, manager, a, b, orderId } = await discountedOrder();
    await returnItems(orderId, manager.token, [{ productId: b.id, quantity: 2 }]); // 160.00 ₽
    expect(await stockOf(ctx, b.id)).toBe(9);
    const spy = vi.spyOn(cardGateway, 'refund');

    const res = await post(`/orders/${orderId}/cancel`, buyer.token, { reason: 'Передумал' });
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([expect.objectContaining({ method: 'card', amountKopecks: 506_67 - 160_00 })]);
    expect(spy.mock.calls[0][0].amountKopecks).toBe(346_67);
    expect(res.body.order).toMatchObject({ status: 'cancelled', refundedKopecks: 506_67 });
    expect(await stockOf(ctx, a.id)).toBe(10);
    expect(await stockOf(ctx, b.id)).toBe(10);
  });

  it('an order refunded item by item in full can still be cancelled without another refund', async () => {
    const { buyer, admin, a, b, orderId } = await discountedOrder();
    await returnItems(orderId, admin.token, [{ productId: a.id, quantity: 1 }, { productId: b.id, quantity: 3 }]);
    const spy = vi.spyOn(cardGateway, 'refund');
    const res = await post(`/orders/${orderId}/cancel`, buyer.token, { reason: 'Передумал' });
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    expect(await stockOf(ctx, b.id)).toBe(10);
  });
});

describe('migrations', () => {
  it('can be re-applied on a database that has refunded payments and returns', async () => {
    const { buyer, manager, b, orderId } = await discountedOrder();
    await returnItems(orderId, manager.token, [{ productId: b.id, quantity: 1 }]);
    await post(`/orders/${orderId}/cancel`, buyer.token, { reason: 'Передумал' });
    await expect(migrate(ctx.pool)).resolves.toBeUndefined();
  });
});
