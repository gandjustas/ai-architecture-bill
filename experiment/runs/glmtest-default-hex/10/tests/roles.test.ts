import assert from 'node:assert/strict';
import test from 'node:test';
import {
  api,
  loginAdmin,
  loginManager,
  loginSupport,
  MANAGER_EMAIL,
  SUPPORT_EMAIL,
  placeOrder,
  registerCustomer,
  startApp,
} from './helpers';

test('roles: manager and support permissions', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const manager = await loginManager(app.baseUrl);
  const support = await loginSupport(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl);
  const bob = await registerCustomer(app.baseUrl);

  const aliceOrder = await placeOrder(app.baseUrl, alice.token, admin, { priceMinorUnits: 50000 });
  const bobOrder = await placeOrder(app.baseUrl, bob.token, admin, { priceMinorUnits: 60000 });

  await t.test('staff accounts exist with their roles', async () => {
    const me = await api(app.baseUrl, '/auth/me', { token: manager });
    assert.equal(me.body.user.role, 'manager');
    assert.equal(me.body.user.email, MANAGER_EMAIL);
    const supportMe = await api(app.baseUrl, '/auth/me', { token: support });
    assert.equal(supportMe.body.user.role, 'support');
    assert.equal(supportMe.body.user.email, SUPPORT_EMAIL);
  });

  await t.test('privileged roles cannot be self-registered', async () => {
    for (const role of ['manager', 'support', 'admin']) {
      const res = await api(app.baseUrl, '/auth/register', {
        method: 'POST',
        body: { email: `intruder-${role}@example.com`, password: 'password123', region: 'msk', role },
      });
      assert.equal(res.status, 403, `role ${role} must not be self-registrable`);
    }
  });

  await t.test('a customer sees only their own orders', async () => {
    const res = await api(app.baseUrl, '/orders', { token: alice.token });
    assert.equal(res.body.orders.length, 1);
    assert.equal(res.body.orders[0].id, aliceOrder.orderId);
  });

  await t.test('a manager sees all orders', async () => {
    const res = await api(app.baseUrl, '/orders', { token: manager });
    assert.equal(res.status, 200);
    const ids = res.body.orders.map((o: any) => o.id).sort();
    assert.deepEqual(ids, [aliceOrder.orderId, bobOrder.orderId].sort());
  });

  await t.test('a manager can read any order but cannot cancel or deliver', async () => {
    const read = await api(app.baseUrl, `/orders/${bobOrder.orderId}`, { token: manager });
    assert.equal(read.status, 200);

    const cancel = await api(app.baseUrl, `/orders/${bobOrder.orderId}/cancel`, {
      method: 'POST',
      token: manager,
    });
    assert.equal(cancel.status, 403);

    const deliver = await api(app.baseUrl, `/orders/${bobOrder.orderId}/deliver`, {
      method: 'POST',
      token: manager,
    });
    assert.equal(deliver.status, 403);
  });

  await t.test('a manager cannot manage the catalog', async () => {
    const res = await api(app.baseUrl, '/products', {
      method: 'POST',
      token: manager,
      body: { title: 'X', priceMinorUnits: 100, currency: 'RUB', stock: 1 },
    });
    assert.equal(res.status, 403);
  });

  await t.test('support views the payment of any order', async () => {
    await api(app.baseUrl, `/orders/${aliceOrder.orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: '4242424242424242' },
    });

    const foreign = await api(app.baseUrl, `/orders/${aliceOrder.orderId}/payment`, {
      token: support,
    });
    assert.equal(foreign.status, 200);
    assert.equal(foreign.body.payments[0].status, 'succeeded');
    assert.equal(foreign.body.paidMinorUnits, foreign.body.totalMinorUnits);
    assert.equal(foreign.body.orderStatus, 'paid');

    // Admin keeps the same ability.
    const byAdmin = await api(app.baseUrl, `/orders/${aliceOrder.orderId}/payment`, {
      token: admin,
    });
    assert.equal(byAdmin.status, 200);
  });

  await t.test('a manager cannot view payments of foreign orders', async () => {
    const res = await api(app.baseUrl, `/orders/${aliceOrder.orderId}/payment`, {
      token: manager,
    });
    assert.equal(res.status, 403);
  });

  await t.test('support cannot cancel orders, so cannot trigger refunds', async () => {
    const before = await api(app.baseUrl, `/orders/${aliceOrder.orderId}`, { token: alice.token });
    assert.equal(before.body.order.status, 'paid');

    const cancel = await api(app.baseUrl, `/orders/${aliceOrder.orderId}/cancel`, {
      method: 'POST',
      token: support,
    });
    assert.equal(cancel.status, 403);

    // The order stays paid and no refund appeared.
    const after = await api(app.baseUrl, `/orders/${aliceOrder.orderId}`, { token: alice.token });
    assert.equal(after.body.order.status, 'paid');
    const refund = await api(app.baseUrl, `/orders/${aliceOrder.orderId}/refund`, {
      token: alice.token,
    });
    assert.equal(refund.status, 404);
  });

  await t.test('support can view refund records of any order', async () => {
    // Alice cancels her own paid order -> refund is created with the reason.
    const cancel = await api(app.baseUrl, `/orders/${aliceOrder.orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'wrong size' },
    });
    assert.equal(cancel.status, 200);

    const refund = await api(app.baseUrl, `/orders/${aliceOrder.orderId}/refund`, {
      token: support,
    });
    assert.equal(refund.status, 200);
    assert.equal(refund.body.refunds[0].method, 'card');
    assert.equal(refund.body.refunds[0].status, 'succeeded');
    assert.equal(refund.body.refunds[0].reason, 'wrong size');
  });

  await t.test('support cannot read foreign order details or pay for them', async () => {
    const order = await api(app.baseUrl, `/orders/${bobOrder.orderId}`, { token: support });
    assert.equal(order.status, 403);

    const pay = await api(app.baseUrl, `/orders/${bobOrder.orderId}/payment`, {
      method: 'POST',
      token: support,
      body: { method: 'card', cardNumber: '4242424242424242' },
    });
    assert.equal(pay.status, 403);
  });
});
