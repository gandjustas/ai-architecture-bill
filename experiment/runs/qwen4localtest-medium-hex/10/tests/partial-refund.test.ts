import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  createProductAsAdmin,
  getRefundRows,
  getStock,
  registerAndLogin,
  setupTestEnv,
  teardownTestEnv,
  TestEnv,
  uniqueEmail,
} from './helpers';

const APPROVED_CARD = '4111111111111111';
const REGION = 'R';

/**
 * Partial refunds: managers and administrators may refund money for
 * selected order positions without cancelling the order. The amount is
 * computed from the returned items taking the order discount into account;
 * several refunds per order are allowed as long as their total does not
 * exceed the paid amount; returned positions go back into stock; refunds
 * are distributed across multiple payments of the order.
 */
describe('partial order-item refunds', () => {
  let env: TestEnv;
  let adminToken: string;
  let managerToken: string;
  let otherRegionManagerToken: string;
  let buyerToken: string;
  let supportToken: string;
  let productA: string; // 100.00 per unit
  let productB: string; // 50.00 per unit

  beforeAll(async () => {
    env = await setupTestEnv();
    adminToken = (await registerAndLogin(env, uniqueEmail('admin'), 'admin', 'password123', REGION)).token;
    managerToken = (await registerAndLogin(env, uniqueEmail('manager'), 'manager', 'password123', REGION)).token;
    otherRegionManagerToken = (
      await registerAndLogin(env, uniqueEmail('manager'), 'manager', 'password123', 'OTHER')
    ).token;
    buyerToken = (await registerAndLogin(env, uniqueEmail('buyer'), 'buyer', 'password123', REGION)).token;
    supportToken = (await registerAndLogin(env, uniqueEmail('support'), 'support', 'password123', REGION)).token;

    productA = (
      await createProductAsAdmin(env, adminToken, { name: 'Item A', priceCents: 10000, stock: 50 })
    ).id;
    productB = (
      await createProductAsAdmin(env, adminToken, { name: 'Item B', priceCents: 5000, stock: 50 })
    ).id;
  });

  afterAll(async () => {
    await teardownTestEnv(env);
  });

  async function checkoutAndPay(
    token: string,
    lines: Array<{ productId: string; quantity: number }>,
    opts: { promoCode?: string; payments?: number[] } = {},
  ): Promise<string> {
    for (const line of lines) {
      const res = await env
        .api()
        .post('/api/cart/items')
        .set(auth(token))
        .send({ productId: line.productId, quantity: line.quantity });
      if (res.status !== 200 && res.status !== 201) {
        throw new Error(`Add to cart failed: ${JSON.stringify(res.body)}`);
      }
    }
    const order = await env
      .api()
      .post('/api/orders')
      .set(auth(token))
      .send({ deliveryRegion: REGION, ...(opts.promoCode ? { promoCode: opts.promoCode } : {}) });
    if (order.status !== 201) {
      throw new Error(`Checkout failed: ${JSON.stringify(order.body)}`);
    }
    const amounts = opts.payments ?? [undefined];
    for (const amount of amounts) {
      const pay = await env
        .api()
        .post(`/api/orders/${order.body.id}/pay`)
        .set(auth(token))
        .send({ method: 'card', cardNumber: APPROVED_CARD, ...(amount ? { amountCents: amount } : {}) });
      if (pay.status !== 200) {
        throw new Error(`Payment failed: ${JSON.stringify(pay.body)}`);
      }
    }
    return order.body.id;
  }

  function refund(orderId: string, token: string, body: unknown) {
    return env.api().post(`/api/orders/${orderId}/refund`).set(auth(token)).send(body);
  }

  it('refunds part of the order without cancelling it and returns stock', async () => {
    const stockBefore = await getStock(env, productA);
    const orderId = await checkoutAndPay(buyerToken, [{ productId: productA, quantity: 2 }]);

    const res = await refund(orderId, managerToken, {
      items: [{ productId: productA, quantity: 1 }],
      reason: 'defective item',
    });
    expect(res.status).toBe(200);
    expect(res.body.amountCents).toBe(10000);
    expect(res.body.currency).toBe('RUB');
    expect(res.body.refundedCount).toBe(1);
    expect(res.body.items).toEqual([{ productId: productA, quantity: 1 }]);

    // The order is NOT cancelled.
    const order = await env.api().get(`/api/orders/${orderId}`).set(auth(buyerToken));
    expect(order.status).toBe(200);
    expect(order.body.status).toBe('paid');

    // The refund record stores the amount, method and returned items.
    const refunds = await getRefundRows(env, orderId);
    expect(refunds).toHaveLength(1);
    expect(refunds[0].amount_cents).toBe(10000);
    expect(refunds[0].method).toBe('card');
    expect(refunds[0].reason).toBe('defective item');
    expect(refunds[0].refund_items).toEqual([{ productId: productA, quantity: 1 }]);

    // The returned position went back into stock.
    expect(await getStock(env, productA)).toBe(stockBefore - 2 + 1);
  });

  it('computes the refund amount taking the order discount into account', async () => {
    // Subtotal 200.00 with SALE20 => discount 40.00, payable 160.00.
    const orderId = await checkoutAndPay(
      buyerToken,
      [{ productId: productA, quantity: 2 }],
      { promoCode: 'SALE20' },
    );

    const res = await refund(orderId, managerToken, {
      items: [{ productId: productA, quantity: 1 }],
    });
    expect(res.status).toBe(200);
    // 100.00 minus the proportional 20% discount share => 80.00.
    expect(res.body.amountCents).toBe(8000);
  });

  it('proportionally shares a discount across several returned lines', async () => {
    // Subtotal 150.00 with SALE20 => discount 30.00, payable 120.00.
    const orderId = await checkoutAndPay(
      buyerToken,
      [
        { productId: productA, quantity: 1 },
        { productId: productB, quantity: 1 },
      ],
      { promoCode: 'SALE20' },
    );

    // Return only item B (50.00 of the 150.00 subtotal): 50.00 - 30% share.
    const res = await refund(orderId, managerToken, {
      items: [{ productId: productB, quantity: 1 }],
    });
    expect(res.status).toBe(200);
    expect(res.body.amountCents).toBe(4000);
  });

  it('allows several refunds per order up to the paid amount', async () => {
    const orderId = await checkoutAndPay(buyerToken, [
      { productId: productA, quantity: 2 },
      { productId: productB, quantity: 1 },
    ]); // 250.00 payable

    const first = await refund(orderId, managerToken, { items: [{ productId: productA, quantity: 1 }] });
    expect(first.status).toBe(200);
    expect(first.body.amountCents).toBe(10000);

    const second = await refund(orderId, adminToken, { items: [{ productId: productB, quantity: 1 }] });
    expect(second.status).toBe(200);
    expect(second.body.amountCents).toBe(5000);

    const third = await refund(orderId, managerToken, { items: [{ productId: productA, quantity: 1 }] });
    expect(third.status).toBe(200);
    expect(third.body.amountCents).toBe(10000);

    // Total refunded equals the paid amount; further refunds are refused.
    const refunds = await getRefundRows(env, orderId);
    expect(refunds.reduce((sum, row) => sum + row.amount_cents, 0)).toBe(25000);

    const again = await refund(orderId, managerToken, { items: [{ productId: productB, quantity: 1 }] });
    expect(again.status).toBe(400);
  });

  it('refuses to refund more of an item than was ordered', async () => {
    const orderId = await checkoutAndPay(buyerToken, [{ productId: productA, quantity: 1 }]);

    const first = await refund(orderId, managerToken, { items: [{ productId: productA, quantity: 1 }] });
    expect(first.status).toBe(200);

    const second = await refund(orderId, managerToken, { items: [{ productId: productA, quantity: 1 }] });
    expect(second.status).toBe(400);
  });

  it('distributes the refund across multiple payments', async () => {
    // Paid in two parts: 100.00 + 50.00.
    const orderId = await checkoutAndPay(
      buyerToken,
      [
        { productId: productA, quantity: 1 },
        { productId: productB, quantity: 1 },
      ],
      { payments: [10000, 5000] },
    );

    // Refunding both items (150.00) must be split over the two payments.
    const res = await refund(orderId, managerToken, {
      items: [
        { productId: productA, quantity: 1 },
        { productId: productB, quantity: 1 },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.amountCents).toBe(15000);
    expect(res.body.refundedCount).toBe(2);

    const refunds = await getRefundRows(env, orderId);
    expect(refunds).toHaveLength(2);
    expect(refunds.map((row) => row.amount_cents).sort((a, b) => a - b)).toEqual([5000, 10000]);
    // The returned items are recorded on the first refund record.
    const withItems = refunds.filter((row) => row.refund_items.length > 0);
    expect(withItems).toHaveLength(1);
    expect(withItems[0].refund_items).toEqual([
      { productId: productA, quantity: 1 },
      { productId: productB, quantity: 1 },
    ]);
  });

  it('accounts for earlier refunds when the order is later cancelled', async () => {
    const stockA = await getStock(env, productA);
    const stockB = await getStock(env, productB);
    const orderId = await checkoutAndPay(buyerToken, [
      { productId: productA, quantity: 2 },
      { productId: productB, quantity: 1 },
    ]); // 250.00 payable

    // Partial refund of one item A first.
    const partial = await refund(orderId, managerToken, { items: [{ productId: productA, quantity: 1 }] });
    expect(partial.status).toBe(200);

    // Cancellation must refund only the remaining 150.00 and return stock
    // only for the positions not yet returned (one item A was refunded).
    const cancel = await env
      .api()
      .post(`/api/orders/${orderId}/cancel`)
      .set(auth(adminToken))
      .send({ reason: 'changed mind' });
    expect(cancel.status).toBe(200);

    const refunds = await getRefundRows(env, orderId);
    expect(refunds.reduce((sum, row) => sum + row.amount_cents, 0)).toBe(25000);
    expect(refunds).toHaveLength(2); // partial refund + cancellation refund

    // Stock: 2 of item A were reserved, 1 returned by the partial refund,
    // 1 returned by the cancellation; item B fully returned by cancel.
    expect(await getStock(env, productA)).toBe(stockA - 2 + 1 + 1);
    expect(await getStock(env, productB)).toBe(stockB - 1 + 1);
  });

  it('rejects refunds for unpaid and cancelled orders', async () => {
    // Unpaid (pending) order.
    for (const line of [{ productId: productA, quantity: 1 }]) {
      await env.api().post('/api/cart/items').set(auth(buyerToken)).send({ productId: line.productId, quantity: line.quantity });
    }
    const pending = await env
      .api()
      .post('/api/orders')
      .set(auth(buyerToken))
      .send({ deliveryRegion: REGION });
    expect(pending.status).toBe(201);
    const pendingRefund = await refund(pending.body.id, managerToken, {
      items: [{ productId: productA, quantity: 1 }],
    });
    expect(pendingRefund.status).toBe(409);
    await env.api().delete('/api/cart').set(auth(buyerToken));
    await env
      .api()
      .post(`/api/orders/${pending.body.id}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: 'cleanup' });

    // Cancelled order.
    const cancelledOrderId = await checkoutAndPay(buyerToken, [{ productId: productA, quantity: 1 }]);
    const cancel = await env
      .api()
      .post(`/api/orders/${cancelledOrderId}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: 'cleanup' });
    expect(cancel.status).toBe(200);
    const cancelledRefund = await refund(cancelledOrderId, managerToken, {
      items: [{ productId: productB, quantity: 1 }],
    });
    expect(cancelledRefund.status).toBe(409);
  });

  it('validates the refund payload', async () => {
    const orderId = await checkoutAndPay(buyerToken, [{ productId: productA, quantity: 2 }]);

    const noItems = await refund(orderId, managerToken, { items: [] });
    expect(noItems.status).toBe(400);

    const unknownItem = await refund(orderId, managerToken, {
      items: [{ productId: '00000000-0000-0000-0000-000000000000', quantity: 1 }],
    });
    expect(unknownItem.status).toBe(400);

    const zeroQty = await refund(orderId, managerToken, {
      items: [{ productId: productA, quantity: 0 }],
    });
    expect(zeroQty.status).toBe(400);

    const tooMany = await refund(orderId, managerToken, {
      items: [{ productId: productA, quantity: 3 }],
    });
    expect(tooMany.status).toBe(400);
  });

  it('allows refunds only for managers and administrators of the order region', async () => {
    const orderId = await checkoutAndPay(buyerToken, [{ productId: productA, quantity: 1 }]);

    const byBuyer = await refund(orderId, buyerToken, { items: [{ productId: productA, quantity: 1 }] });
    expect(byBuyer.status).toBe(403);

    const bySupport = await refund(orderId, supportToken, { items: [{ productId: productA, quantity: 1 }] });
    expect(bySupport.status).toBe(403);

    const byOtherRegion = await refund(orderId, otherRegionManagerToken, {
      items: [{ productId: productA, quantity: 1 }],
    });
    expect(byOtherRegion.status).toBe(403);

    const byAdmin = await refund(orderId, adminToken, { items: [{ productId: productA, quantity: 1 }] });
    expect(byAdmin.status).toBe(200);
  });
});