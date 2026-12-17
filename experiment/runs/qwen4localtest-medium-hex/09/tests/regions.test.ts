import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  createProductAsAdmin,
  getPaymentRows,
  registerAndLogin,
  setupTestEnv,
  teardownTestEnv,
  TestEnv,
  uniqueEmail,
} from './helpers';

const APPROVED_CARD = '4111111111111111';

/**
 * Region-based access rules:
 * - users have a region; orders have a delivery region taken from the
 *   buyer's delivery address at checkout;
 * - managers and administrators see and cancel only orders of their region;
 * - support sees payments only for orders of their region;
 * - buyers still see only their own orders.
 */
describe('region-based access control', () => {
  let env: TestEnv;
  let adminMskToken: string;
  let adminSpbToken: string;
  let managerMskToken: string;
  let managerSpbToken: string;
  let supportMskToken: string;
  let supportSpbToken: string;
  let buyerMskToken: string;
  let buyerMsk2Token: string;
  let buyerSpbToken: string;
  let productId: string;

  beforeAll(async () => {
    env = await setupTestEnv();
    adminMskToken = (await registerAndLogin(env, uniqueEmail('admin'), 'admin', 'password123', 'MSK')).token;
    adminSpbToken = (await registerAndLogin(env, uniqueEmail('admin'), 'admin', 'password123', 'SPB')).token;
    managerMskToken = (await registerAndLogin(env, uniqueEmail('manager'), 'manager', 'password123', 'MSK')).token;
    managerSpbToken = (await registerAndLogin(env, uniqueEmail('manager'), 'manager', 'password123', 'SPB')).token;
    supportMskToken = (await registerAndLogin(env, uniqueEmail('support'), 'support', 'password123', 'MSK')).token;
    supportSpbToken = (await registerAndLogin(env, uniqueEmail('support'), 'support', 'password123', 'SPB')).token;
    buyerMskToken = (await registerAndLogin(env, uniqueEmail('buyer'), 'buyer', 'password123', 'MSK')).token;
    buyerMsk2Token = (await registerAndLogin(env, uniqueEmail('buyer'), 'buyer', 'password123', 'MSK')).token;
    buyerSpbToken = (await registerAndLogin(env, uniqueEmail('buyer'), 'buyer', 'password123', 'SPB')).token;

    const product = await createProductAsAdmin(env, adminMskToken, {
      name: 'Region test item',
      priceCents: 20000,
      stock: 50,
    });
    productId = product.id;
  });

  afterAll(async () => {
    await teardownTestEnv(env);
  });

  async function checkoutAs(token: string, deliveryRegion?: string) {
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(token))
      .send({ productId, quantity: 1 });
    const res = await env
      .api()
      .post('/api/orders')
      .set(auth(token))
      .send(deliveryRegion ? { deliveryRegion } : {});
    if (res.status !== 201) {
      throw new Error(`Checkout failed (${res.status}): ${JSON.stringify(res.body)}`);
    }
    return res.body;
  }

  it('registration validates the region', async () => {
    const withRegion = await env
      .api()
      .post('/api/auth/register')
      .send({ email: uniqueEmail('mgr'), password: 'password123', role: 'manager', region: 'NSK' });
    expect(withRegion.status).toBe(201);
    expect(withRegion.body.region).toBe('NSK');

    const defaultRegion = await env
      .api()
      .post('/api/auth/register')
      .send({ email: uniqueEmail('buyer'), password: 'password123' });
    expect(defaultRegion.status).toBe(201);
    expect(defaultRegion.body.region).toBe('DEFAULT');

    const empty = await env
      .api()
      .post('/api/auth/register')
      .send({ email: uniqueEmail('buyer'), password: 'password123', region: '   ' });
    expect(empty.status).toBe(400);
  });

  it('takes the order delivery region from the buyer input', async () => {
    const mskOrder = await checkoutAs(buyerMskToken, 'MSK');
    expect(mskOrder.deliveryRegion).toBe('MSK');

    const defaultOrder = await checkoutAs(buyerSpbToken);
    expect(defaultOrder.deliveryRegion).toBe('DEFAULT');

    const bad = await env
      .api()
      .post('/api/orders')
      .set(auth(buyerMsk2Token))
      .send({ deliveryRegion: '  ' });
    expect(bad.status).toBe(400);
    // Clean the cart left by the rejected checkout.
    await env.api().delete('/api/cart').set(auth(buyerMsk2Token));
  });

  it('lets managers see only orders of their region', async () => {
    const mskOrder = await checkoutAs(buyerMskToken, 'MSK');
    const spbOrder = await checkoutAs(buyerSpbToken, 'SPB');

    const mskList = await env.api().get('/api/orders').set(auth(managerMskToken));
    expect(mskList.status).toBe(200);
    const mskIds = mskList.body.map((o: { id: string }) => o.id);
    expect(mskIds).toContain(mskOrder.id);
    expect(mskIds).not.toContain(spbOrder.id);

    const spbList = await env.api().get('/api/orders').set(auth(managerSpbToken));
    const spbIds = spbList.body.map((o: { id: string }) => o.id);
    expect(spbIds).toContain(spbOrder.id);
    expect(spbIds).not.toContain(mskOrder.id);

    // Cross-region read is forbidden.
    const crossView = await env.api().get(`/api/orders/${spbOrder.id}`).set(auth(managerMskToken));
    expect(crossView.status).toBe(403);
  });

  it('lets administrators cancel only orders of their region', async () => {
    const mskOrder = await checkoutAs(buyerMskToken, 'MSK');
    const spbOrder = await checkoutAs(buyerSpbToken, 'SPB');

    // Cross-region cancel is forbidden.
    const crossCancel = await env
      .api()
      .post(`/api/orders/${spbOrder.id}/cancel`)
      .set(auth(adminMskToken))
      .send({ reason: 'cross region' });
    expect(crossCancel.status).toBe(403);

    // Same-region cancel works.
    const ownCancel = await env
      .api()
      .post(`/api/orders/${mskOrder.id}/cancel`)
      .set(auth(adminMskToken))
      .send({ reason: 'same region' });
    expect(ownCancel.status).toBe(200);
    expect(ownCancel.body.status).toBe('cancelled');
  });

  it('keeps buyer visibility unchanged: buyers see only their own orders', async () => {
    const buyer1Order = await checkoutAs(buyerMskToken, 'MSK');
    const buyer2Order = await checkoutAs(buyerMsk2Token, 'MSK');

    const list = await env.api().get('/api/orders').set(auth(buyerMskToken));
    expect(list.status).toBe(200);
    const ids = list.body.map((o: { id: string }) => o.id);
    expect(ids).toContain(buyer1Order.id);
    expect(ids).not.toContain(buyer2Order.id);

    // Both orders are in the same region, yet a buyer sees neither of the
    // other buyer's orders; a manager of that region sees both.
    const managerList = await env.api().get('/api/orders').set(auth(managerMskToken));
    const managerIds = managerList.body.map((o: { id: string }) => o.id);
    expect(managerIds).toContain(buyer1Order.id);
    expect(managerIds).toContain(buyer2Order.id);
  });

  it('lets support see payments only for orders of their region', async () => {
    const mskOrder = await checkoutAs(buyerMskToken, 'MSK');
    const spbOrder = await checkoutAs(buyerSpbToken, 'SPB');

    await env
      .api()
      .post(`/api/orders/${mskOrder.id}/pay`)
      .set(auth(buyerMskToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });
    await env
      .api()
      .post(`/api/orders/${spbOrder.id}/pay`)
      .set(auth(buyerSpbToken))
      .send({ method: 'card', cardNumber: APPROVED_CARD });

    const mskPayments = await getPaymentRows(env, mskOrder.id);
    const spbPayments = await getPaymentRows(env, spbOrder.id);
    expect(mskPayments).toHaveLength(1);
    expect(spbPayments).toHaveLength(1);

    const mskView = await env.api().get('/api/payments').set(auth(supportMskToken));
    expect(mskView.status).toBe(200);
    const mskIds = mskView.body.map((p: { orderId: string }) => p.orderId);
    expect(mskIds).toContain(mskOrder.id);
    expect(mskIds).not.toContain(spbOrder.id);

    const spbView = await env.api().get('/api/payments').set(auth(supportSpbToken));
    const spbIds = spbView.body.map((p: { orderId: string }) => p.orderId);
    expect(spbIds).toContain(spbOrder.id);
    expect(spbIds).not.toContain(mskOrder.id);

    // Administrators see payments of all regions.
    const adminView = await env.api().get('/api/payments').set(auth(adminMskToken));
    expect(adminView.status).toBe(200);
    const adminIds = adminView.body.map((p: { orderId: string }) => p.orderId);
    expect(adminIds).toContain(mskOrder.id);
    expect(adminIds).toContain(spbOrder.id);
  });

  it('does not let support cancel orders, even in their own region', async () => {
    const order = await checkoutAs(buyerMskToken, 'MSK');
    const cancel = await env
      .api()
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(supportMskToken))
      .send({ reason: 'support should not cancel' });
    expect(cancel.status).toBe(403);
  });
});