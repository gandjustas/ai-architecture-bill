import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  createProductAsAdmin,
  getRefundRow,
  registerAndLogin,
  setupTestEnv,
  teardownTestEnv,
  TestEnv,
  uniqueEmail,
} from './helpers';

const APPROVED_CARD = '4111111111111111';

/**
 * Cancellation rules:
 * - the assembly stage (assembly_started) can be started by an administrator;
 * - a paid order can be cancelled only while assembly has not started;
 * - an unpaid order cannot be cancelled after assembly has started either;
 * - the canceller provides the reason, which ends up in the refund and in
 *   the buyer notification.
 */
describe('order assembly stage and cancellation rules', () => {
  let env: TestEnv;
  let adminToken: string;
  let managerToken: string;
  let buyerToken: string;
  let buyerId: string;

  beforeAll(async () => {
    env = await setupTestEnv();
    adminToken = (await registerAndLogin(env, uniqueEmail('admin'), 'admin')).token;
    managerToken = (await registerAndLogin(env, uniqueEmail('manager'), 'manager')).token;
    const buyer = await registerAndLogin(env, uniqueEmail('buyer'));
    buyerToken = buyer.token;
    buyerId = buyer.id;
  });

  afterAll(async () => {
    await teardownTestEnv(env);
  });

  async function newOrder(name: string, priceCents = 20000, stock = 10) {
    const product = await createProductAsAdmin(env, adminToken, {
      name,
      priceCents,
      stock,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;
    return { product, order };
  }

  it('lets an administrator start assembly; a buyer or manager cannot', async () => {
    const { order } = await newOrder('Assembly rights item');

    const buyerTry = await env
      .api()
      .post(`/api/orders/${order.id}/assemble`)
      .set(auth(buyerToken));
    expect(buyerTry.status).toBe(403);

    const managerTry = await env
      .api()
      .post(`/api/orders/${order.id}/assemble`)
      .set(auth(managerToken));
    expect(managerTry.status).toBe(403);

    const adminTry = await env
      .api()
      .post(`/api/orders/${order.id}/assemble`)
      .set(auth(adminToken));
    expect(adminTry.status).toBe(200);
    expect(adminTry.body.assemblyStarted).toBe(true);

    // Starting assembly twice is rejected.
    const again = await env
      .api()
      .post(`/api/orders/${order.id}/assemble`)
      .set(auth(adminToken));
    expect(again.status).toBe(409);
  });

  it('forbids cancelling a paid order once assembly has started', async () => {
    const { product, order } = await newOrder('Paid assembled item');
    await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });

    await env
      .api()
      .post(`/api/orders/${order.id}/assemble`)
      .set(auth(adminToken));

    const cancel = await env
      .api()
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: 'changed my mind' });
    expect(cancel.status).toBe(409);
    expect(cancel.body.message).toContain('assembly');

    // No refund was created and stock is still deducted.
    const refundCheck = await env.pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [order.id]);
    expect(refundCheck.rowCount).toBe(0);
  });

  it('forbids cancelling an unpaid order once assembly has started', async () => {
    const { order } = await newOrder('Unpaid assembled item');

    await env
      .api()
      .post(`/api/orders/${order.id}/assemble`)
      .set(auth(adminToken));

    const cancel = await env
      .api()
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: 'no longer needed' });
    expect(cancel.status).toBe(409);
  });

  it('still cancels paid and unpaid orders while assembly has not started', async () => {
    // Paid order, no assembly: cancel with refund.
    const { product: paidProduct, order: paidOrder } = await newOrder('Paid not assembled');
    await env
      .api()
      .post(`/api/orders/${paidOrder.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });

    const paidCancel = await env
      .api()
      .post(`/api/orders/${paidOrder.id}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: 'client refused delivery' });
    expect(paidCancel.status).toBe(200);
    expect(paidCancel.body.status).toBe('cancelled');

    const refund = await getRefundRow(env, paidOrder.id);
    expect(refund.reason).toBe('client refused delivery');

    const refundNotification = env.container.notifications.notificationsFor(buyerId).find(
      (n) => n.orderId === paidOrder.id,
    );
    expect(refundNotification!.refunded).toBe(true);
    expect(refundNotification!.reason).toBe('client refused delivery');

    // Unpaid order, no assembly: cancel without refund.
    const { order: unpaidOrder } = await newOrder('Unpaid not assembled');
    const unpaidCancel = await env
      .api()
      .post(`/api/orders/${unpaidOrder.id}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: 'ordered by mistake' });
    expect(unpaidCancel.status).toBe(200);

    const unpaidNotification = env.container.notifications.notificationsFor(buyerId).find(
      (n) => n.orderId === unpaidOrder.id,
    );
    expect(unpaidNotification!.refunded).toBe(false);
    expect(unpaidNotification!.reason).toBe('ordered by mistake');
  });

  it('requires a cancellation reason', async () => {
    const { order } = await newOrder('No reason item');

    const noReason = await env
      .api()
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyerToken))
      .send({});
    expect(noReason.status).toBe(400);

    const emptyReason = await env
      .api()
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: '   ' });
    expect(emptyReason.status).toBe(400);

    // The order is still cancellable with a proper reason.
    const withReason = await env
      .api()
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: 'fine' });
    expect(withReason.status).toBe(200);
  });

  it('rejects starting assembly for delivered or cancelled orders', async () => {
    // Delivered order.
    const { order: deliveredOrder } = await newOrder('Delivered assembly item');
    await env
      .api()
      .post(`/api/orders/${deliveredOrder.id}/pay`)
      .set(auth(buyerToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });
    await env
      .api()
      .post(`/api/orders/${deliveredOrder.id}/deliver`)
      .set(auth(adminToken));

    const deliverTry = await env
      .api()
      .post(`/api/orders/${deliveredOrder.id}/assemble`)
      .set(auth(adminToken));
    expect(deliverTry.status).toBe(409);

    // Cancelled order.
    const { order: cancelledOrder } = await newOrder('Cancelled assembly item');
    await env
      .api()
      .post(`/api/orders/${cancelledOrder.id}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: 'test' });

    const cancelTry = await env
      .api()
      .post(`/api/orders/${cancelledOrder.id}/assemble`)
      .set(auth(adminToken));
    expect(cancelTry.status).toBe(409);
  });
});