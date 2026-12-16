import { describe, expect, it } from 'vitest';
import { ConflictError, ForbiddenError, NotFoundError, PaymentError } from '../src/shared/errors.js';
import { buildHarness, seedProduct, seedUser, type Harness } from './helpers/harness.js';

async function placePendingOrder(h: Harness, userId: string, orderPrice = 10000) {
  const product = await seedProduct(h, { priceKopecks: orderPrice, stock: 5 });
  await h.addCartItem.execute(userId, product.id, 1);
  return h.placeOrder.execute(userId);
}

describe('payments context', () => {
  it('pays a pending order: records the payment and marks the order paid', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const order = await placePendingOrder(h, user.id, 19500);

    const { payment, orderId } = await h.payOrder.execute({ orderId: order.id, userId: user.id });

    expect(orderId).toBe(order.id);
    expect(payment.status).toBe('succeeded');
    expect(payment.amountKopecks).toBe(19500);
    expect(payment.providerRef).toBeTruthy();
    expect(h.gateway.calls).toBe(1);
    expect(h.gateway.lastAmountKopecks).toBe(19500);

    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('paid');
    expect(after!.paidAt).not.toBeNull();
  });

  it('records a failed payment and keeps the order pending', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const order = await placePendingOrder(h, user.id);

    h.gateway.succeed = false;
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id }))
      .rejects.toThrow(PaymentError);

    const [payment] = await h.payments.findByOrderId(order.id);
    expect(payment!.status).toBe('failed');
    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('pending_payment');
  });

  it('rejects paying an already-paid order', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const order = await placePendingOrder(h, user.id);

    await h.payOrder.execute({ orderId: order.id, userId: user.id });
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id }))
      .rejects.toThrow(ConflictError);
  });

  it('rejects paying a cancelled order', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const order = await placePendingOrder(h, user.id);
    await h.cancelOrder.execute(order.id, user.id, 'buyer');

    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id }))
      .rejects.toThrow(ConflictError);
  });

  it('forbids paying someone else\'s order', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const other = await seedUser(h, 'other@example.com');
    const order = await placePendingOrder(h, buyer.id);

    await expect(h.payOrder.execute({ orderId: order.id, userId: other.id }))
      .rejects.toThrow(ForbiddenError);
  });

  it('rejects unknown orders', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    await expect(h.payOrder.execute({ orderId: 'no-such-order', userId: user.id }))
      .rejects.toThrow(NotFoundError);
  });

  it('lists payments for an order with ownership rules', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const other = await seedUser(h, 'other@example.com');
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin');
    const order = await placePendingOrder(h, buyer.id);
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id });

    expect(await h.getOrderPayments.execute(order.id, buyer.id, 'buyer')).toHaveLength(1);
    expect(await h.getOrderPayments.execute(order.id, admin.id, 'admin')).toHaveLength(1);
    await expect(h.getOrderPayments.execute(order.id, other.id, 'buyer'))
      .rejects.toThrow(ForbiddenError);
  });
});
