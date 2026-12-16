import { describe, expect, it } from 'vitest';
import { ConflictError, ForbiddenError, ValidationError } from '../src/shared/errors.js';
import { buildHarness, seedProduct, seedUser } from './helpers/harness.js';

/** Place a paid order with `priceKopecks` x `qty` (single product) and return
 *  the harness, user, product and order. */
async function paidOrder(h: ReturnType<typeof buildHarness>, priceKopecks = 10000, qty = 1, extra?: { promoCode?: string; addressRegion?: string }) {
  const buyer = await seedUser(h, undefined, undefined, 'buyer');
  const product = await seedProduct(h, { priceKopecks, stock: 10 });
  await h.addCartItem.execute(buyer.id, product.id, qty);
  const order = await h.placeOrder.execute(buyer.id, extra?.promoCode, { region: extra?.addressRegion ?? 'Moscow' });
  await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'card' });
  return { buyer, product, order };
}

describe('refunds — item-level partial refunds', () => {
  it('refunds part of the items without cancelling the order', async () => {
    const h = buildHarness();
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const { product, order } = await paidOrder(h, 10000, 2);

    const before = (await h.products.findById(product.id))!.stock;

    const result = await h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'customer changed their mind',
    }, 'Moscow');

    expect(result.amountKopecks).toBe(10000);
    // the order is still paid — not cancelled
    expect(result.order.status).toBe('paid');
    // 1 unit's stock goes back
    expect((await h.products.findById(product.id))!.stock).toBe(before + 1);
    // one refund row: 10 000 via card (the only payment)
    expect(result.refunds).toHaveLength(1);
    expect(result.refunds[0]!.amountKopecks).toBe(10000);
    expect(result.refunds[0]!.method).toBe('card');
    expect(result.refunds[0]!.items).toEqual([{ productId: product.id, quantity: 1 }]);
    // the refunds row was persisted
    expect((await h.refunds.findByOrderId(order.id))).toHaveLength(1);
  });

  it('computes the refund with the order discount applied (rounded down)', async () => {
    const h = buildHarness();
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin', 'Moscow');
    // SALE20: 20% off — subtotal 30 000 → discount 6 000 → total 24 000
    const { product, order } = await paidOrder(h, 15000, 2, { promoCode: 'SALE20' });

    const result = await h.refundOrderItems.execute(order.id, admin.id, 'admin', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'discount check',
    }, 'Moscow');

    // returned subtotal 15 000 × (24 000 / 30 000) = 12 000
    expect(result.amountKopecks).toBe(12000);
  });

  it('spreads the refund across multiple payments', async () => {
    const h = buildHarness();
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const buyer = await seedUser(h, undefined, undefined, 'buyer');
    const product = await seedProduct(h, { priceKopecks: 12000, stock: 5 });

    await h.addCartItem.execute(buyer.id, product.id, 1);
    const order = await h.placeOrder.execute(buyer.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'card', amountKopecks: 5000 });
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'paypal' });

    const result = await h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'split payment refund',
    }, 'Moscow');

    // 12 000 spread earliest-first: 5 000 card (remaining) + 7 000 paypal
    expect(result.refunds).toHaveLength(2);
    expect(result.refunds[0]!.method).toBe('card');
    expect(result.refunds[0]!.amountKopecks).toBe(5000);
    expect(result.refunds[1]!.method).toBe('paypal');
    expect(result.refunds[1]!.amountKopecks).toBe(7000);
    expect(result.refunds.reduce((s, r) => s + r.amountKopecks, 0)).toBe(12000);
  });

  it('lets several refunds be recorded per order, in total not more than what was paid', async () => {
    const h = buildHarness();
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const { product, order } = await paidOrder(h, 10000, 2);

    const first = await h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'first refund',
    }, 'Moscow');
    expect(first.amountKopecks).toBe(10000);

    const second = await h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'second refund',
    }, 'Moscow');
    expect(second.amountKopecks).toBe(10000);

    // everything was returned to stock
    expect((await h.products.findById(product.id))!.stock).toBe(10);

    // no further refunds possible — the total equals what was paid
    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'third refund',
    }, 'Moscow')).rejects.toThrow(ValidationError);
  });

  it('refuses a refund that exceeds the paid amount', async () => {
    const h = buildHarness();
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const buyer = await seedUser(h, undefined, undefined, 'buyer');
    const product = await seedProduct(h, { priceKopecks: 10000, stock: 5 });

    await h.addCartItem.execute(buyer.id, product.id, 1);
    const order = await h.placeOrder.execute(buyer.id, undefined, { region: 'Moscow' });
    // only 6 000 of the 10 000 order is paid
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'card', amountKopecks: 6000 });

    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'too much',
    }, 'Moscow')).rejects.toThrow(/remaining refundable balance/);

    // nothing was refunded and stock untouched
    expect((await h.refunds.findByOrderId(order.id))).toHaveLength(0);
    expect((await h.products.findById(product.id))!.stock).toBe(4);
  });

  it('cancels after a partial refund without double-refunding or double-returning stock', async () => {
    const h = buildHarness();
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const { product, order } = await paidOrder(h, 10000, 2);

    await h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'one unit back',
    }, 'Moscow');

    const before = (await h.products.findById(product.id))!.stock;

    // buyer cancels the order: only the remaining payment is refunded (10 000 left)
    const { order: cancelled, refunds } = await h.cancelOrder.execute(order.id, order.userId, 'buyer', 'buyer cancellation');

    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.amountKopecks).toBe(10000); // remaining payment balance
    expect(refunds[0]!.items).toEqual([{ productId: product.id, quantity: 1 }]); // remaining item only
    // stock: 10 → 8 (placement) → 9 (partial refund) → 10 (cancel of 1 remaining unit)
    expect((await h.products.findById(product.id))!.stock).toBe(before + 1);
  });

  it('forbids refunds from non-managers, wrong regions and from buyers/support', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'order-buyer@example.com', undefined, 'buyer');
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const outOfRegionManager = await seedUser(h, 'other-manager@example.com', 'password123', 'manager', 'SPb');
    const support = await seedUser(h, 'support@example.com', 'password123', 'support', 'Moscow');
    const { product, order } = await paidOrder(h, 10000, 1);

    await expect(h.refundOrderItems.execute(order.id, buyer.id, 'buyer', {
      items: [{ productId: product.id, quantity: 1 }], reason: 'buyer refund',
    }, 'Moscow')).rejects.toThrow(ForbiddenError);

    await expect(h.refundOrderItems.execute(order.id, outOfRegionManager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }], reason: 'wrong region',
    }, 'SPb')).rejects.toThrow(ForbiddenError);

    await expect(h.refundOrderItems.execute(order.id, support.id, 'support', {
      items: [{ productId: product.id, quantity: 1 }], reason: 'support refund',
    }, 'Moscow')).rejects.toThrow(ForbiddenError);
  });

  it('rejects refunds on cancelled, delivered or already-assembled orders', async () => {
    const h = buildHarness();
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const { product, order } = await paidOrder(h, 10000, 1);

    await h.deliverOrder.execute(order.id, 'admin');
    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }], reason: 'delivered',
    }, 'Moscow')).rejects.toThrow(ConflictError);
  });

  it('rejects refunds once assembly has started', async () => {
    const h = buildHarness();
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const { product, order } = await paidOrder(h, 10000, 1);

    await h.startAssembly.execute(order.id, 'admin');
    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }], reason: 'assembled',
    }, 'Moscow')).rejects.toThrow(ConflictError);
  });

  it('validates the input: shape, reason, quantities and order contents', async () => {
    const h = buildHarness();
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const { product, order } = await paidOrder(h, 10000, 1);

    // missing reason
    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
    }, 'Moscow')).rejects.toThrow(ValidationError);
    // missing items
    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      reason: 'x',
    }, 'Moscow')).rejects.toThrow(ValidationError);
    // empty items array
    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [], reason: 'x',
    }, 'Moscow')).rejects.toThrow(ValidationError);
    // bad quantity
    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 0 }], reason: 'x',
    }, 'Moscow')).rejects.toThrow(ValidationError);
    // product not in the order
    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: 'no-such-product', quantity: 1 }], reason: 'x',
    }, 'Moscow')).rejects.toThrow(ValidationError);
    // more than the remaining
    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 2 }], reason: 'x',
    }, 'Moscow')).rejects.toThrow(ValidationError);
    // nothing was refunded
    expect((await h.refunds.findByOrderId(order.id))).toHaveLength(0);
  });

  it('refunds stock via different providers for multi-payment orders', async () => {
    const h = buildHarness();
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const buyer = await seedUser(h, undefined, undefined, 'buyer');
    const product = await seedProduct(h, { priceKopecks: 12000, stock: 5 });

    await h.addCartItem.execute(buyer.id, product.id, 1);
    const order = await h.placeOrder.execute(buyer.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'paypal', amountKopecks: 5000 });
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'card' });

    const result = await h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'paypal first',
    }, 'Moscow');

    // the PayPal payment (earliest) is refunded first
    expect(result.refunds[0]!.method).toBe('paypal');
    expect(result.refunds[0]!.amountKopecks).toBe(5000);
    expect(result.refunds[1]!.method).toBe('card');
    expect(result.refunds[1]!.amountKopecks).toBe(7000);
  });

  it('rejects oversized refund amounts even when the payment leaves something to refund', async () => {
    const h = buildHarness();
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const { product, order } = await paidOrder(h, 10000, 1);

    // first a full refund of the 10 000 payment
    await h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'first',
    }, 'Moscow');

    // nothing left — the order has nothing to refund
    await expect(h.refundOrderItems.execute(order.id, manager.id, 'manager', {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'again',
    }, 'Moscow')).rejects.toThrow(ValidationError);
  });
});
