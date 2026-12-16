import { describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  addToCart,
  app,
  cancel,
  checkout,
  createAdmin,
  createProduct,
  deliver,
  getNotifications,
  getOrder,
  getProduct,
  goodCard,
  pay,
  registerUser,
  startPicking,
} from './helpers';

async function setupPaidOrder() {
  const admin = await createAdmin();
  const customer = await registerUser();
  const product = await createProduct(admin.token, { name: 'Drone', price: 150000, stock: 5 });
  await addToCart(customer.token, product.id, 1);
  const order = await checkout(customer.token);
  await pay(customer.token, order.id, goodCard);
  return { admin, customer, product, order };
}

describe('POST /api/orders/:id/pick', () => {
  it('admin starts picking on a paid order', async () => {
    const { admin, customer, order } = await setupPaidOrder();

    const res = await startPicking(admin.token, order.id);

    expect(res.status).toBe(200);
    expect(res.body.pickingStarted).toBe(true);
    expect(typeof res.body.pickingStartedAt).toBe('string');
    expect(res.body.status).toBe('paid');

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.pickingStarted).toBe(true);
  });

  it('picking can also start while the order is still unpaid', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 200000, stock: 3 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);

    const res = await startPicking(admin.token, order.id);

    expect(res.status).toBe(200);
    expect(res.body.pickingStarted).toBe(true);
    expect(res.body.status).toBe('pending_payment');
  });

  it('only admins can start picking', async () => {
    const { customer, order } = await setupPaidOrder();
    const manager = await registerUser({ role: 'manager' });
    const support = await registerUser({ role: 'support' });

    expect((await startPicking(customer.token, order.id)).status).toBe(403);
    expect((await startPicking(manager.token, order.id)).status).toBe(403);
    expect((await startPicking(support.token, order.id)).status).toBe(403);
    expect((await startPicking('no-token', order.id)).status).toBe(401);
    // The order was not touched.
    expect((await getOrder(customer.token, order.id)).body.pickingStarted).toBe(false);
  });

  it('rejects picking twice, and picking cancelled or delivered orders', async () => {
    const { admin, customer, order } = await setupPaidOrder();

    expect((await startPicking(admin.token, order.id)).status).toBe(200);
    expect((await startPicking(admin.token, order.id)).status).toBe(409);

    await deliver(admin.token, order.id);
    expect((await startPicking(admin.token, order.id)).status).toBe(409);
    expect((await getOrder(customer.token, order.id)).body.status).toBe('delivered');

    const admin2 = await createAdmin();
    const customer2 = await registerUser();
    const product = await createProduct(admin2.token, { price: 10000, stock: 3 });
    await addToCart(customer2.token, product.id, 1);
    const cancelled = await checkout(customer2.token);
    await cancel(customer2.token, cancelled.id);
    expect((await startPicking(admin2.token, cancelled.id)).status).toBe(409);
  });

  it('returns 404 for an unknown order', async () => {
    const admin = await createAdmin();
    const res = await startPicking(admin.token, 999999);
    expect(res.status).toBe(404);
  });
});

describe('cancellation is blocked once picking has started', () => {
  it('a paid order cannot be cancelled after picking started', async () => {
    const { admin, customer, product, order } = await setupPaidOrder();
    await startPicking(admin.token, order.id);

    const res = await cancel(customer.token, order.id, 'Too slow');

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/picking/i);
    // Stock is not returned and the order stays paid.
    expect((await getProduct(product.id)).stock).toBe(4);
    expect((await getOrder(customer.token, order.id)).body.status).toBe('paid');
    expect((await getOrder(customer.token, order.id)).body.refunds).toHaveLength(0);
  });

  it('even an admin cannot cancel after picking started', async () => {
    const { admin, customer, order } = await setupPaidOrder();
    await startPicking(admin.token, order.id);

    const res = await cancel(admin.token, order.id, 'Admin mistake');

    expect(res.status).toBe(409);
    expect((await getOrder(customer.token, order.id)).body.status).toBe('paid');
  });

  it('an unpaid order cannot be cancelled after picking started either', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 3 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);
    await startPicking(admin.token, order.id);

    const res = await cancel(customer.token, order.id, 'Changed my mind');

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/picking/i);
    expect((await getProduct(product.id)).stock).toBe(2);
    expect((await getOrder(customer.token, order.id)).body.status).toBe('pending_payment');
  });

  it('an unpaid order with started picking can still be paid', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 200000, stock: 3 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);
    await startPicking(admin.token, order.id);

    const res = await pay(customer.token, order.id, goodCard);

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
    expect((await getProduct(product.id)).stock).toBe(2);
  });

  it('before picking everything works as before', async () => {
    const { admin, customer, product, order } = await setupPaidOrder();

    const res = await cancel(customer.token, order.id, 'Found a better price');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect((await getProduct(product.id)).stock).toBe(5);
  });
});

describe('cancellation reason', () => {
  it('is required', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 3 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);

    const noBody = await request(app)
      .post(`/api/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${customer.token}`);
    expect(noBody.status).toBe(400);

    const emptyReason = await cancel(customer.token, order.id, '   ');
    expect(emptyReason.status).toBe(400);

    expect((await getOrder(customer.token, order.id)).body.status).toBe('pending_payment');
  });

  it('is recorded on the refund of a cancelled paid order', async () => {
    const { customer, order } = await setupPaidOrder();

    const res = await cancel(customer.token, order.id, 'Wrong color');

    expect(res.status).toBe(200);
    expect(res.body.refunds).toHaveLength(1);
    expect(res.body.refunds[0].reason).toBe('Wrong color');

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.refunds[0].reason).toBe('Wrong color');
  });

  it('is included in the buyer notification for both paid and unpaid cancels', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 50000, stock: 5 });

    await addToCart(customer.token, product.id, 1);
    const unpaid = await checkout(customer.token);
    await cancel(customer.token, unpaid.id, 'Just browsing');

    await addToCart(customer.token, product.id, 1);
    const paid = await checkout(customer.token);
    await pay(customer.token, paid.id, goodCard);
    await cancel(customer.token, paid.id, 'Duplicate order');

    const notifications = await getNotifications(customer.token);
    const byOrder = new Map(
      notifications.body.map((n: { payload: { orderId: number } }) => [n.payload.orderId, n]),
    );

    const unpaidNotification = byOrder.get(unpaid.id);
    expect(unpaidNotification.type).toBe('order_cancelled');
    expect(unpaidNotification.payload.reason).toBe('Just browsing');

    const paidNotification = byOrder.get(paid.id);
    expect(paidNotification.type).toBe('order_cancelled');
    expect(paidNotification.payload.reason).toBe('Duplicate order');
    expect(paidNotification.payload.refunds[0]).toMatchObject({ provider: 'card' });
  });

  it('keeps the canceller\u2019s reason when an admin cancels someone else\u2019s order', async () => {
    const { admin, customer, order } = await setupPaidOrder();

    const res = await cancel(admin.token, order.id, 'Payment fraud suspected');

    expect(res.status).toBe(200);
    expect(res.body.refunds[0].reason).toBe('Payment fraud suspected');

    const notifications = await getNotifications(customer.token);
    const notification = notifications.body.find(
      (n: { payload: { orderId: number } }) => n.payload.orderId === order.id,
    );
    expect(notification.payload.reason).toBe('Payment fraud suspected');
    expect(notification.userId).toBe(customer.user.id);
  });
});
