import { describe, expect, it } from 'vitest';
import {
  addToCart,
  cancel,
  capturePaypal,
  checkout,
  createAdmin,
  createProduct,
  deliver,
  getNotifications,
  getOrder,
  getProduct,
  goodCard,
  pay,
  paypalAccount,
  paypalLockedAccount,
  refundRestrictedCard,
  registerUser,
  startPaypal,
} from './helpers';

async function setupAndPay(card: Record<string, unknown>) {
  const admin = await createAdmin();
  const customer = await registerUser();
  const product = await createProduct(admin.token, { price: 250000, stock: 4 });
  await addToCart(customer.token, product.id, 2);
  const order = await checkout(customer.token);
  const paid = await pay(customer.token, order.id, card);
  if (paid.status !== 200) {
    throw new Error(`payment failed: ${paid.status} ${JSON.stringify(paid.body)}`);
  }
  return { admin, customer, product, order };
}

async function setupAndPayPaypal(accountEmail: string) {
  const admin = await createAdmin();
  const customer = await registerUser();
  const product = await createProduct(admin.token, { price: 250000, stock: 4 });
  await addToCart(customer.token, product.id, 2);
  const order = await checkout(customer.token);
  const session = await startPaypal(customer.token, order.id);
  const captured = await capturePaypal(customer.token, order.id, {
    approvalToken: session.body.approvalToken,
    accountEmail,
  });
  if (captured.status !== 200) {
    throw new Error(`paypal capture failed: ${captured.status} ${JSON.stringify(captured.body)}`);
  }
  return { admin, customer, product, order };
}

describe('cancelling a paid order issues a refund via the original provider', () => {
  it('refunds a card payment through the card gateway', async () => {
    const { customer, product, order } = await setupAndPay(goodCard);
    expect((await getProduct(product.id)).stock).toBe(2); // deducted at checkout

    const res = await cancel(customer.token, order.id);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.refunds).toHaveLength(1);
    expect(res.body.refunds[0]).toMatchObject({
      provider: 'card',
      status: 'succeeded',
      amount: 500000, // full refund
    });
    expect(res.body.refunds[0].refundId).toMatch(/^ref_/);

    // Stock is returned after the refund.
    expect((await getProduct(product.id)).stock).toBe(4);

    // The refund stays visible in the order history.
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.status).toBe('cancelled');
    expect(stored.body.refunds).toHaveLength(1);
  });

  it('refunds a PayPal payment through the PayPal gateway', async () => {
    const { customer, product, order } = await setupAndPayPaypal(paypalAccount.accountEmail);

    const res = await cancel(customer.token, order.id);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.refunds).toHaveLength(1);
    expect(res.body.refunds[0]).toMatchObject({ provider: 'paypal', status: 'succeeded', amount: 500000 });
    expect(res.body.refunds[0].refundId).toMatch(/^REFUND-/);
    expect((await getProduct(product.id)).stock).toBe(4);
  });

  it('notifies the buyer when a paid order is cancelled and refunded', async () => {
    const { customer, order } = await setupAndPay(goodCard);

    await cancel(customer.token, order.id);

    const res = await getNotifications(customer.token);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].type).toBe('order_cancelled');
    expect(res.body[0].userId).toBe(customer.user.id);
    expect(res.body[0].payload.orderId).toBe(order.id);
    expect(res.body[0].payload.refunds).toHaveLength(1);
    expect(res.body[0].payload.refunds[0]).toMatchObject({ provider: 'card', amount: 500000 });
  });

  it('keeps the order paid when the refund is declined and lets the buyer retry', async () => {
    const { customer, product, order } = await setupAndPay(refundRestrictedCard);

    const res = await cancel(customer.token, order.id);

    expect(res.status).toBe(402);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.refunds[0].status).toBe('declined');
    expect(res.body.refunds[0].failureReason).toBe('refund_not_allowed');
    // No stock returned while the money is not returned either.
    expect((await getProduct(product.id)).stock).toBe(2);

    // The declined attempt is recorded and the buyer is notified.
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.status).toBe('paid');
    expect(stored.body.refunds).toHaveLength(1);
    expect(stored.body.refunds[0].status).toBe('declined');

    const notifications = await getNotifications(customer.token);
    expect(notifications.body).toHaveLength(1);
    expect(notifications.body[0].type).toBe('refund_failed');
    expect(notifications.body[0].payload.orderId).toBe(order.id);

    // Retrying the cancellation attempts the refund again and declines again.
    const retry = await cancel(customer.token, order.id);
    expect(retry.status).toBe(402);
    expect((await getOrder(customer.token, order.id)).body.refunds).toHaveLength(2);
    expect((await getProduct(product.id)).stock).toBe(2);
  });

  it('keeps the order paid when a PayPal refund is declined', async () => {
    const { customer, product, order } = await setupAndPayPaypal(paypalLockedAccount.accountEmail);

    const res = await cancel(customer.token, order.id);

    expect(res.status).toBe(402);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.refunds[0].provider).toBe('paypal');
    expect(res.body.refunds[0].status).toBe('declined');
    expect(res.body.refunds[0].failureReason).toBe('refund_not_allowed');
    expect((await getProduct(product.id)).stock).toBe(2);
  });
});

describe('order delivery', () => {
  it('admin marks a paid order as delivered', async () => {
    const { admin, customer, order } = await setupAndPay(goodCard);

    const res = await deliver(admin.token, order.id);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('delivered');
    expect((await getOrder(customer.token, order.id)).body.status).toBe('delivered');
  });

  it('forbids delivery marking for customers and guests', async () => {
    const { customer, order } = await setupAndPay(goodCard);

    const customerRes = await deliver(customer.token, order.id);
    expect(customerRes.status).toBe(403);
    expect((await getOrder(customer.token, order.id)).body.status).toBe('paid');

    const guestRes = await deliver('no-token', order.id);
    expect(guestRes.status).toBe(401);
  });

  it('rejects delivering unpaid, cancelled and already delivered orders', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 10 });

    await addToCart(customer.token, product.id, 1);
    const pending = await checkout(customer.token);
    const pendingRes = await deliver(admin.token, pending.id);
    expect(pendingRes.status).toBe(409);
    expect(pendingRes.body.error).toContain('pending_payment');

    await cancel(customer.token, pending.id);
    const cancelledRes = await deliver(admin.token, pending.id);
    expect(cancelledRes.status).toBe(409);

    await addToCart(customer.token, product.id, 1);
    const paidOrder = await checkout(customer.token);
    await pay(customer.token, paidOrder.id, goodCard);
    await deliver(admin.token, paidOrder.id);
    const againRes = await deliver(admin.token, paidOrder.id);
    expect(againRes.status).toBe(409);
    expect(againRes.body.error).toContain('delivered');
  });

  it('returns 404 for an unknown order', async () => {
    const admin = await createAdmin();
    const res = await deliver(admin.token, 999999);
    expect(res.status).toBe(404);
  });
});

describe('delivered orders cannot be cancelled', () => {
  it('rejects cancelling a delivered order and keeps stock deducted', async () => {
    const { admin, customer, product, order } = await setupAndPay(goodCard);
    await deliver(admin.token, order.id);

    const res = await cancel(customer.token, order.id);

    expect(res.status).toBe(409);
    expect(res.body.error).toContain('Delivered');
    expect((await getProduct(product.id)).stock).toBe(2);
    expect((await getOrder(customer.token, order.id)).body.status).toBe('delivered');
  });
});

describe('notifications', () => {
  it('notifies the buyer when an unpaid order is cancelled', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);

    await cancel(customer.token, order.id);

    const res = await getNotifications(customer.token);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ type: 'order_cancelled', userId: customer.user.id });
    expect(res.body[0].payload.orderId).toBe(order.id);
    expect(res.body[0].payload.refund).toBeUndefined();
  });

  it('a customer sees only own notifications, an admin sees all', async () => {
    const admin = await createAdmin();
    const alice = await registerUser();
    const bob = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 10 });

    for (const user of [alice, bob]) {
      await addToCart(user.token, product.id, 1);
      const order = await checkout(user.token);
      await cancel(user.token, order.id);
    }

    const aliceRes = await getNotifications(alice.token);
    expect(aliceRes.body).toHaveLength(1);
    expect(aliceRes.body[0].userId).toBe(alice.user.id);

    const adminRes = await getNotifications(admin.token);
    expect(adminRes.body).toHaveLength(2);
  });

  it('requires authentication', async () => {
    const res = await getNotifications('no-token');
    expect(res.status).toBe(401);
  });
});
