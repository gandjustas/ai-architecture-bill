import { describe, expect, it } from 'vitest';
import { ConflictError, ForbiddenError, NotFoundError, PaymentError, ValidationError } from '../src/shared/errors.js';
import { buildHarness, seedProduct, seedUser, type Harness } from './helpers/harness.js';

async function placePendingOrder(h: Harness, userId: string, orderPrice = 10000) {
  const product = await seedProduct(h, { priceKopecks: orderPrice, stock: 5 });
  await h.addCartItem.execute(userId, product.id, 1);
  return h.placeOrder.execute(userId, undefined, { region: 'Moscow' });
}

describe('payments context', () => {
  it('pays a pending order: records the payment and marks the order paid', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const order = await placePendingOrder(h, user.id, 19500);

    const { payment, orderId } = await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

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
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' }))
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

    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' }))
      .rejects.toThrow(ConflictError);
  });

  it('rejects paying a cancelled order', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const order = await placePendingOrder(h, user.id);
    await h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation');

    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' }))
      .rejects.toThrow(ConflictError);
  });

  it('forbids paying someone else\'s order', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const other = await seedUser(h, 'other@example.com');
    const order = await placePendingOrder(h, buyer.id);

    await expect(h.payOrder.execute({ orderId: order.id, userId: other.id, method: 'card' }))
      .rejects.toThrow(ForbiddenError);
  });

  it('rejects unknown orders', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    await expect(h.payOrder.execute({ orderId: 'no-such-order', userId: user.id, method: 'card' }))
      .rejects.toThrow(NotFoundError);
  });

  it('lists payments for an order with ownership rules', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const other = await seedUser(h, 'other@example.com');
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin', 'Moscow');
    const order = await placePendingOrder(h, buyer.id);
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'card' });

    expect(await h.getOrderPayments.execute(order.id, buyer.id, 'buyer')).toHaveLength(1);
    expect(await h.getOrderPayments.execute(order.id, admin.id, 'admin', 'Moscow')).toHaveLength(1);
    await expect(h.getOrderPayments.execute(order.id, other.id, 'buyer'))
      .rejects.toThrow(ForbiddenError);
  });

  it('lets support and admin see payments for orders in their region, buyers and managers only their own', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const manager = await seedUser(h, 'manager@example.com', 'password123', 'manager', 'Moscow');
    const support = await seedUser(h, 'support@example.com', 'password123', 'support', 'Moscow');
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin', 'Moscow');
    const order = await placePendingOrder(h, buyer.id);
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'card' });

    expect(await h.getOrderPayments.execute(order.id, support.id, 'support', 'Moscow')).toHaveLength(1);
    expect(await h.getOrderPayments.execute(order.id, admin.id, 'admin', 'Moscow')).toHaveLength(1);
    // manager is not a payments viewer for another buyer's order
    await expect(h.getOrderPayments.execute(order.id, manager.id, 'manager', 'Moscow')).rejects.toThrow(ForbiddenError);
  });

  it('forbids support and admin from seeing payments for orders of another region', async () => {
    const h = buildHarness();
    const buyer = await seedUser(h, 'buyer@example.com');
    const support = await seedUser(h, 'support@example.com', 'password123', 'support', 'Moscow');
    const admin = await seedUser(h, 'admin@example.com', 'password123', 'admin', 'Moscow');
    const product = await seedProduct(h, { priceKopecks: 10000, stock: 5 });
    await h.addCartItem.execute(buyer.id, product.id, 1);
    // delivered to SPb — outside the staff regions
    const order = await h.placeOrder.execute(buyer.id, undefined, { region: 'SPb' });
    await h.payOrder.execute({ orderId: order.id, userId: buyer.id, method: 'card' });

    await expect(h.getOrderPayments.execute(order.id, support.id, 'support', 'Moscow')).rejects.toThrow(ForbiddenError);
    await expect(h.getOrderPayments.execute(order.id, admin.id, 'admin', 'Moscow')).rejects.toThrow(ForbiddenError);

    // the same support can still see the payments once it is in the right region
    expect(await h.getOrderPayments.execute(order.id, support.id, 'support', 'SPb')).toHaveLength(1);
  });
});

describe('payments context — minimum payable order', () => {
  it('rejects a RUB order below 100.00 (and allows exactly 100.00)', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { priceKopecks: 5000, stock: 5 }); // 50.00 RUB

    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' }))
      .rejects.toThrow(ValidationError);

    // no payment was recorded and the order stays pending
    expect(await h.payments.findByOrderId(order.id)).toHaveLength(0);
    expect((await h.orders.findById(order.id))!.status).toBe('pending_payment');

    const exact = await h.createProduct.execute({ name: 'Exact', priceKopecks: 10000, stock: 2 });
    await h.addCartItem.execute(user.id, exact.id, 1);
    const exactOrder = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    const { payment } = await h.payOrder.execute({ orderId: exactOrder.id, userId: user.id, method: 'card' });
    expect(payment.status).toBe('succeeded');
  });

  it('rejects a USD order below 2.00 (and allows exactly 2.00)', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await h.createProduct.execute({ name: 'Usd', priceKopecks: 150, stock: 5, currency: 'USD' });

    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' }))
      .rejects.toThrow(ValidationError);
    expect(await h.payments.findByOrderId(order.id)).toHaveLength(0);

    const exact = await h.createProduct.execute({ name: 'Exact', priceKopecks: 200, stock: 2, currency: 'USD' });
    await h.addCartItem.execute(user.id, exact.id, 1);
    const exactOrder = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    const { payment } = await h.payOrder.execute({ orderId: exactOrder.id, userId: user.id, method: 'card' });
    expect(payment.status).toBe('succeeded');
    expect(payment.currency).toBe('USD');
  });

  it('rejects a PayPal payment below the minimum for the order currency', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await h.createProduct.execute({ name: 'Eur', priceKopecks: 199, stock: 5, currency: 'EUR' });

    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' }))
      .rejects.toThrow(ValidationError);
    expect(await h.payments.findByOrderId(order.id)).toHaveLength(0);
    expect(h.payPalGateway.createOrderCalls).toBe(0);
  });

  it('applies the minimum rule to the post-discount total', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    // subtotal 120.00 RUB → SALE20 20% → total 96.00 < the 100.00 minimum
    const product = await seedProduct(h, { priceKopecks: 12_000, stock: 3 });

    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, 'SALE20', { region: 'Moscow' });
    expect(order.discountKopecks).toBe(Math.floor(12_000 * 0.20));
    expect(order.totalKopecks).toBe(12_000 - Math.floor(12_000 * 0.20)); // 9_600

    // the payment is rejected — the charged amount is below the minimum
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' }))
      .rejects.toThrow(ValidationError);
    expect(await h.payments.findByOrderId(order.id)).toHaveLength(0);

    // the same order without the promo code would pass (subtotal ≥ 100.00)
    const product2 = await seedProduct(h, { name: 'No promo', priceKopecks: 12_000, stock: 3 });
    await h.addCartItem.execute(user.id, product2.id, 1);
    const order2 = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    const { payment } = await h.payOrder.execute({ orderId: order2.id, userId: user.id, method: 'card' });
    expect(payment.status).toBe('succeeded');
    expect(payment.amountKopecks).toBe(12_000);
  });

  it('charges the discounted total and refunds the same amount', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { priceKopecks: 60_000, stock: 5 });

    await h.addCartItem.execute(user.id, product.id, 2);
    // subtotal 120 000 → 20% SALE20 → 96 000
    const order = await h.placeOrder.execute(user.id, 'SALE20', { region: 'Moscow' });
    expect(order.totalKopecks).toBe(96_000);

    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });
    const [payment] = await h.payments.findByOrderId(order.id);
    expect(payment!.amountKopecks).toBe(96_000);

    const { refunds } = await h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation');
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.amountKopecks).toBe(96_000);
  });
});

describe('payments context — partial payments', () => {
  it('pays an order in parts through different providers until it is covered', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { priceKopecks: 30_000, stock: 3 });

    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    expect(order.totalKopecks).toBe(30_000);

    // first installment — 10 000 via the card; the order stays pending
    const first = await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card', amountKopecks: 10_000 });
    expect(first.paidInFull).toBe(false);
    expect(first.payment.amountKopecks).toBe(10_000);
    expect(h.gateway.lastAmountKopecks).toBe(10_000);
    expect((await h.orders.findById(order.id))!.status).toBe('pending_payment');

    // second installment — the remaining 20 000 via PayPal; the order becomes paid
    const second = await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' });
    expect(second.paidInFull).toBe(true);
    expect(second.payment.amountKopecks).toBe(20_000);
    expect(h.payPalGateway.lastChargedAmountKopecks).toBe(20_000);

    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('paid');
    expect(after!.paidAt).not.toBeNull();

    // two succeeded payments, each through its own provider
    const payments = await h.payments.findByOrderId(order.id);
    expect(payments).toHaveLength(2);
    expect(payments.map((p) => p.amountKopecks).sort()).toEqual([10_000, 20_000]);
    expect(payments.map((p) => p.method).sort()).toEqual(['card', 'paypal']);

    // no further payment allowed
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' }))
      .rejects.toThrow(ConflictError);
  });

  it('rejects overpayment and invalid amounts before any payment is recorded', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { priceKopecks: 30_000, stock: 3 });

    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });

    // overpay the full remaining balance
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card', amountKopecks: 30_001 }))
      .rejects.toThrow(ValidationError);
    // invalid amounts
    for (const bad of [0, -1, 1.5, '50', null, NaN]) {
      await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card', amountKopecks: bad }))
        .rejects.toThrow(ValidationError);
    }

    expect(await h.payments.findByOrderId(order.id)).toHaveLength(0);
    expect(h.gateway.calls).toBe(0);
    expect((await h.orders.findById(order.id))!.status).toBe('pending_payment');
  });

  it('refunds every succeeded payment on cancellation, through its own provider', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { priceKopecks: 30_000, stock: 3 });

    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });

    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card', amountKopecks: 10_000 });
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' });

    const { order: cancelled, refunds } = await h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation');
    expect(cancelled.status).toBe('cancelled');
    expect(refunds).toHaveLength(2);
    expect(refunds.map((r) => r.amountKopecks).sort()).toEqual([10_000, 20_000]);
    expect(refunds.map((r) => r.method).sort()).toEqual(['card', 'paypal']);
    expect(h.gateway.refundCalls).toBe(1);
    expect(h.payPalGateway.refundCalls).toBe(1);
    expect(h.refunds.rows).toHaveLength(2);

    // notification lists both refunds
    const notification = h.notifications.sent[0]!;
    expect(notification.refunded).toBe(true);
    expect(notification.refundAmountKopecks).toBe(30_000);
    expect(notification.refunds).toHaveLength(2);

    // stock returned
    expect((await h.products.findById(product.id))!.stock).toBe(3);
  });

  it('rejects cancellation when one refund is declined, leaving the order untouched', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await seedProduct(h, { priceKopecks: 30_000, stock: 3 });

    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card', amountKopecks: 10_000 });
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' });

    // card refund declined — nothing is recorded, the order is not cancelled
    h.gateway.failRefund = true;
    await expect(h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation')).rejects.toThrow(PaymentError);

    expect(h.refunds.rows).toHaveLength(0);
    expect(h.notifications.sent).toHaveLength(0);
    expect((await h.orders.findById(order.id))!.status).toBe('paid');
    // stock is untouched — the cancel never ran
    expect((await h.products.findById(product.id))!.stock).toBe(2);
    // the PayPal refund was never attempted either — the operation aborts before any rows are written
    expect(h.payPalGateway.refundCalls).toBe(0);
  });
});

describe('payments context — PayPal', () => {
  it('pays a pending order through PayPal (create + capture)', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const order = await placePendingOrder(h, user.id, 19900);

    const { payment } = await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' });

    expect(payment.method).toBe('paypal');
    expect(payment.status).toBe('succeeded');
    expect(payment.amountKopecks).toBe(19900);
    expect(payment.providerRef).toMatch(/^PAYPAL-CAPTURE-/);
    expect(payment.cardLast4).toBeNull();
    expect(h.payPalGateway.createOrderCalls).toBe(1);
    expect(h.payPalGateway.captureOrderCalls).toBe(1);
    expect(h.gateway.calls).toBe(0);

    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('paid');
  });

  it('records a failed payment when PayPal order creation fails', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const order = await placePendingOrder(h, user.id);

    h.payPalGateway.failCreate = true;
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' }))
      .rejects.toThrow(PaymentError);

    expect(h.payPalGateway.captureOrderCalls).toBe(0);
    const [payment] = await h.payments.findByOrderId(order.id);
    expect(payment!.method).toBe('paypal');
    expect(payment!.status).toBe('failed');
    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('pending_payment');
  });

  it('records a failed payment when PayPal capture fails', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const order = await placePendingOrder(h, user.id);

    h.payPalGateway.failCapture = true;
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'paypal' }))
      .rejects.toThrow(PaymentError);

    expect(h.payPalGateway.createOrderCalls).toBe(1);
    expect(h.payPalGateway.captureOrderCalls).toBe(1);
    const [payment] = await h.payments.findByOrderId(order.id);
    expect(payment!.status).toBe('failed');
    const after = await h.orders.findById(order.id);
    expect(after!.status).toBe('pending_payment');
  });

  it('rejects an unknown payment method', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const order = await placePendingOrder(h, user.id);

    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'bitcoin' }))
      .rejects.toThrow(ValidationError);
    await expect(h.payOrder.execute({ orderId: order.id, userId: user.id, method: undefined }))
      .rejects.toThrow(ValidationError);
  });

  it('charges in the order currency — not a caller-chosen one', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await h.createProduct.execute({ name: 'Usd', priceKopecks: 12345, stock: 5, currency: 'USD' });
    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    expect(order.currency).toBe('USD');

    const { payment } = await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });
    expect(payment.currency).toBe('USD');
    expect(payment.amountKopecks).toBe(12345);

    const [stored] = await h.payments.findByOrderId(order.id);
    expect(stored!.currency).toBe('USD');
  });

  it('refunds in the order currency', async () => {
    const h = buildHarness();
    const user = await seedUser(h);
    const product = await h.createProduct.execute({ name: 'Eur', priceKopecks: 700, stock: 5, currency: 'EUR' });
    await h.addCartItem.execute(user.id, product.id, 1);
    const order = await h.placeOrder.execute(user.id, undefined, { region: 'Moscow' });
    await h.payOrder.execute({ orderId: order.id, userId: user.id, method: 'card' });

    const { refunds } = await h.cancelOrder.execute(order.id, user.id, 'buyer', 'test cancellation');
    expect(refunds[0]!.currency).toBe('EUR');
    expect(refunds[0]!.method).toBe('card');

    const [stored] = await h.refunds.findByOrderId(order.id);
    expect(stored!.currency).toBe('EUR');
  });
});
