import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  createProductAsAdmin,
  getPaymentRow,
  registerAndLogin,
  setupTestEnv,
  teardownTestEnv,
  TestEnv,
  uniqueEmail,
} from './helpers';

const APPROVED_CARD = '4111111111111111';

describe('roles: buyer, manager, admin, support', () => {
  let env: TestEnv;
  let adminToken: string;
  let managerToken: string;
  let supportToken: string;
  let buyer1Token: string;
  let buyer1Id: string;
  let buyer2Token: string;

  beforeAll(async () => {
    env = await setupTestEnv();
    adminToken = (await registerAndLogin(env, uniqueEmail('admin'), 'admin')).token;
    managerToken = (await registerAndLogin(env, uniqueEmail('manager'), 'manager')).token;
    supportToken = (await registerAndLogin(env, uniqueEmail('support'), 'support')).token;
    const buyer1 = await registerAndLogin(env, uniqueEmail('buyer1'));
    buyer1Token = buyer1.token;
    buyer1Id = buyer1.id;
    buyer2Token = (await registerAndLogin(env, uniqueEmail('buyer2'))).token;
  });

  afterAll(async () => {
    await teardownTestEnv(env);
  });

  it('registers manager and support roles, rejects unknown roles', async () => {
    const manager = await registerAndLogin(env, uniqueEmail('manager2'), 'manager');
    expect(manager.role).toBe('manager');

    const support = await registerAndLogin(env, uniqueEmail('support2'), 'support');
    expect(support.role).toBe('support');

    const bad = await env
      .api()
      .post('/api/auth/register')
      .send({ email: uniqueEmail('cashier'), password: 'password123', role: 'cashier' });
    expect(bad.status).toBe(400);
  });

  it('lets a manager see all orders while buyers see only their own', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Role test item',
      priceCents: 10000,
      stock: 20,
    });

    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyer1Token))
      .send({ productId: product.id, quantity: 1 });
    const orderA = (await env.api().post('/api/orders').set(auth(buyer1Token))).body;

    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyer2Token))
      .send({ productId: product.id, quantity: 1 });
    const orderB = (await env.api().post('/api/orders').set(auth(buyer2Token))).body;

    const managerList = await env.api().get('/api/orders').set(auth(managerToken));
    expect(managerList.status).toBe(200);
    const managerIds = managerList.body.map((o: { id: string }) => o.id);
    expect(managerIds).toContain(orderA.id);
    expect(managerIds).toContain(orderB.id);

    const buyer1List = await env.api().get('/api/orders').set(auth(buyer1Token));
    const buyer1Ids = buyer1List.body.map((o: { id: string }) => o.id);
    expect(buyer1Ids).toContain(orderA.id);
    expect(buyer1Ids).not.toContain(orderB.id);

    // A manager can read any order too.
    const managerView = await env.api().get(`/api/orders/${orderB.id}`).set(auth(managerToken));
    expect(managerView.status).toBe(200);
    expect(managerView.body.id).toBe(orderB.id);
  });

  it('lets the administrator cancel any order, but not a manager', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Cancel rights item',
      priceCents: 5000,
      stock: 10,
    });

    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyer1Token))
      .send({ productId: product.id, quantity: 1 });
    const buyerOrder = (await env.api().post('/api/orders').set(auth(buyer1Token))).body;

    // A manager cannot cancel an order that is not his.
    const managerCancel = await env
      .api()
      .post(`/api/orders/${buyerOrder.id}/cancel`)
      .set(auth(managerToken))
      .send({ reason: 'manager test' });
    expect(managerCancel.status).toBe(403);

    // The administrator can cancel any order.
    const adminCancel = await env
      .api()
      .post(`/api/orders/${buyerOrder.id}/cancel`)
      .set(auth(adminToken))
      .send({ reason: 'admin test' });
    expect(adminCancel.status).toBe(200);
    expect(adminCancel.body.status).toBe('cancelled');
  });

  it('lets support view payments but forbids refunds and order management', async () => {
    const product = await createProductAsAdmin(env, adminToken, {
      name: 'Payments item',
      priceCents: 30000,
      stock: 10,
    });

    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyer1Token))
      .send({ productId: product.id, quantity: 1 });
    const order = (await env.api().post('/api/orders').set(auth(buyer1Token))).body;
    await env
      .api()
      .post(`/api/orders/${order.id}/pay`)
      .set(auth(buyer1Token))
      .send({ method: 'card', cardNumber: APPROVED_CARD });

    const payment = await getPaymentRow(env, order.id);
    expect(payment.status).toBe('approved');

    // Support sees payments.
    const supportList = await env.api().get('/api/payments').set(auth(supportToken));
    expect(supportList.status).toBe(200);
    expect(supportList.body.some((p: { id: string }) => p.id === payment.id)).toBe(true);

    // Administrators see payments too; buyers and managers do not.
    const adminList = await env.api().get('/api/payments').set(auth(adminToken));
    expect(adminList.status).toBe(200);

    const buyerList = await env.api().get('/api/payments').set(auth(buyer1Token));
    expect(buyerList.status).toBe(403);

    const managerList = await env.api().get('/api/payments').set(auth(managerToken));
    expect(managerList.status).toBe(403);

    // Support cannot refund: cancelling (the only way to trigger a refund)
    // is forbidden for support on someone else's order.
    const supportCancel = await env
      .api()
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(supportToken))
      .send({ reason: 'support test' });
    expect(supportCancel.status).toBe(403);

    // Support cannot deliver orders either.
    const supportDeliver = await env
      .api()
      .post(`/api/orders/${order.id}/deliver`)
      .set(auth(supportToken));
    expect(supportDeliver.status).toBe(403);
  });

  it('keeps buyer visibility unchanged: buyers never see payments or others\' orders', async () => {
    // buyer1 has no orders of their own at this point check via own list only
    const buyerList = await env.api().get('/api/orders').set(auth(buyer1Token));
    expect(buyerList.status).toBe(200);
    const ownIds = buyerList.body.map((o: { userId: string }) => o.userId);
    expect(ownIds.every((id: string) => id === buyer1Id)).toBe(true);
  });
});