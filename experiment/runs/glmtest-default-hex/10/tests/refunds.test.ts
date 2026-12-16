import assert from 'node:assert/strict';
import test from 'node:test';
import { Order } from '../src/contexts/orders/domain/order';
import { OrderEventNotifier } from '../src/contexts/orders/domain/ports';
import {
  addToCart,
  api,
  CARD_OK,
  createProduct,
  loginAdmin,
  PAYPAL_OK,
  placeOrder,
  registerCustomer,
  startApp,
} from './helpers';

interface CancelNotification {
  userId: string;
  orderId: string;
  refunded: boolean;
  reason: string | null;
}

test('refunds and delivery: cancelling paid orders', async (t) => {
  const notifications: CancelNotification[] = [];
  const notifier: OrderEventNotifier = {
    async notifyOrderCancelled(order: Order, refunded: boolean): Promise<void> {
      notifications.push({
        userId: order.userId,
        orderId: order.id,
        refunded,
        reason: order.cancellationReason,
      });
    },
  };

  const app = await startApp({ notifier });
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl);

  async function payWith(token: string, orderId: string, body: object): Promise<any> {
    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token,
      body,
    });
    assert.equal(res.status, 201, `payment failed: ${JSON.stringify(res.body)}`);
    return res.body;
  }

  await t.test('delivery requires admin and a paid order', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);

    const forbidden = await api(app.baseUrl, `/orders/${orderId}/deliver`, {
      method: 'POST',
      token: alice.token,
    });
    assert.equal(forbidden.status, 403);

    const pending = await api(app.baseUrl, `/orders/${orderId}/deliver`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(pending.status, 409);
  });

  await t.test('admin can mark a paid order as delivered', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    await payWith(alice.token, orderId, { method: 'card', cardNumber: CARD_OK });

    const res = await api(app.baseUrl, `/orders/${orderId}/deliver`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.order.status, 'delivered');

    const view = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(view.body.order.status, 'delivered');
  });

  await t.test('a delivered order can no longer be cancelled by anyone', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 300000, stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 2);
    const placed = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    const orderId = placed.body.order.id;
    await payWith(alice.token, orderId, { method: 'card', cardNumber: CARD_OK });
    await api(app.baseUrl, `/orders/${orderId}/deliver`, { method: 'POST', token: admin });

    // Assembly/delivery stage reached: cancellation is closed for everyone.
    const byCustomer = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'too late' },
    });
    assert.equal(byCustomer.status, 409);

    const byAdmin = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: admin,
      body: { reason: 'too late' },
    });
    assert.equal(byAdmin.status, 409);

    // No refund was created because the cancellation never happened.
    const refund = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: alice.token });
    assert.equal(refund.status, 404);
  });

  await t.test('cancelling a card-paid order refunds via card and restores stock', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 300000, stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 2);
    const placed = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    const orderId = placed.body.order.id;
    const total = placed.body.order.totalMinorUnits; // 600000

    await payWith(alice.token, orderId, { method: 'card', cardNumber: CARD_OK });
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 3);

    const notificationsBefore = notifications.length;
    const res = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'found a better price' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.order.status, 'cancelled');
    assert.equal(res.body.order.cancellationReason, 'found a better price');

    // Money came back through the same provider (card) with the reason recorded.
    const refund = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: alice.token });
    assert.equal(refund.status, 200);
    assert.equal(refund.body.refunds.length, 1);
    assert.equal(refund.body.refunds[0].method, 'card');
    assert.equal(refund.body.refunds[0].status, 'succeeded');
    assert.equal(refund.body.refunds[0].amountMinorUnits, total);
    assert.equal(refund.body.refunds[0].reason, 'found a better price');
    assert.ok(refund.body.refunds[0].reference);
    assert.equal(
      refund.body.refunds[0].paymentId,
      (await api(app.baseUrl, `/orders/${orderId}/payment`, { token: alice.token })).body.payments[0].id,
    );
    assert.equal(refund.body.refundedMinorUnits, total);

    // Stock went back to the warehouse.
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 5);

    // The buyer was notified about the cancellation with the refund and the reason.
    assert.equal(notifications.length, notificationsBefore + 1);
    assert.deepEqual(notifications[notifications.length - 1], {
      userId: placed.body.order.userId,
      orderId,
      refunded: true,
      reason: 'found a better price',
    });
  });

  await t.test('cancelling a PayPal-paid order refunds via PayPal', async () => {
    const { orderId, total } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 80000,
      quantity: 1,
    });
    await payWith(alice.token, orderId, { method: 'paypal', paypalAccount: PAYPAL_OK });

    const res = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'ordered the wrong model' },
    });
    assert.equal(res.status, 200);

    const refund = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: alice.token });
    assert.equal(refund.status, 200);
    assert.equal(refund.body.refunds[0].method, 'paypal');
    assert.equal(refund.body.refunds[0].status, 'succeeded');
    assert.equal(refund.body.refunds[0].amountMinorUnits, total);
    assert.equal(refund.body.refunds[0].reason, 'ordered the wrong model');
    assert.ok(String(refund.body.refunds[0].reference).startsWith('PAYPAL-REFUND-'));
  });

  await t.test('an order without a refund has none to show', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    const res = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: alice.token });
    assert.equal(res.status, 404);
  });

  await t.test('notifications fire only for successful cancellations', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    const before = notifications.length;

    // A foreign customer cannot cancel -> no notification. Note: permission
    // is checked before the reason is validated.
    const bob = await registerCustomer(app.baseUrl);
    const forbidden = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: bob.token,
    });
    assert.equal(forbidden.status, 403);
    assert.equal(notifications.length, before);

    // The owner cancels a pending order -> notified with the reason, nothing was refunded.
    const res = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'duplicate order' },
    });
    assert.equal(res.status, 200);
    assert.equal(notifications.length, before + 1);
    assert.deepEqual(notifications[notifications.length - 1], {
      userId: (await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token })).body.order.userId,
      orderId,
      refunded: false,
      reason: 'duplicate order',
    });
  });
});
