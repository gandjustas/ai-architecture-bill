import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addToCart,
  api,
  CARD_OK,
  createProduct,
  loginAdmin,
  loginManager,
  loginSupport,
  placeOrder,
  registerCustomer,
  startApp,
} from './helpers';

test('assembly: the picking stage gates cancellation', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const manager = await loginManager(app.baseUrl);
  const support = await loginSupport(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl);

  async function payFor(token: string, orderId: string): Promise<void> {
    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(res.status, 201, `payment failed: ${JSON.stringify(res.body)}`);
  }

  await t.test('only administrators can start assembly', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    for (const token of [alice.token, manager, support]) {
      const res = await api(app.baseUrl, `/orders/${orderId}/assembly-start`, {
        method: 'POST',
        token,
      });
      assert.equal(res.status, 403);
    }
    const byAdmin = await api(app.baseUrl, `/orders/${orderId}/assembly-start`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(byAdmin.status, 200);
    assert.equal(byAdmin.body.order.assemblyStarted, true);
  });

  await t.test('assembly cannot start twice', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    const first = await api(app.baseUrl, `/orders/${orderId}/assembly-start`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(first.status, 200);
    const second = await api(app.baseUrl, `/orders/${orderId}/assembly-start`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(second.status, 409);
  });

  await t.test('assembly cannot start on delivered or cancelled orders', async () => {
    const delivered = await placeOrder(app.baseUrl, alice.token, admin, { priceMinorUnits: 60000 });
    await payFor(alice.token, delivered.orderId);
    await api(app.baseUrl, `/orders/${delivered.orderId}/deliver`, { method: 'POST', token: admin });
    const onDelivered = await api(app.baseUrl, `/orders/${delivered.orderId}/assembly-start`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(onDelivered.status, 409);

    const cancelled = await placeOrder(app.baseUrl, alice.token, admin, { priceMinorUnits: 61000 });
    const cancel = await api(app.baseUrl, `/orders/${cancelled.orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'duplicate' },
    });
    assert.equal(cancel.status, 200);
    const onCancelled = await api(app.baseUrl, `/orders/${cancelled.orderId}/assembly-start`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(onCancelled.status, 409);
  });

  await t.test('a paid order cannot be cancelled once assembly started', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 300000, stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 2);
    const placed = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    const orderId = placed.body.order.id;
    await payFor(alice.token, orderId);
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 3);

    const started = await api(app.baseUrl, `/orders/${orderId}/assembly-start`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(started.status, 200);

    // The owner cannot cancel anymore.
    const byOwner = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'changed my mind' },
    });
    assert.equal(byOwner.status, 409);
    assert.match(byOwner.body.error.message, /assembly has started/);

    // Neither can the administrator.
    const byAdmin = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: admin,
      body: { reason: 'out of stock everywhere' },
    });
    assert.equal(byAdmin.status, 409);

    // The check happened before any money moved: no refund, stock kept.
    const refund = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: alice.token });
    assert.equal(refund.status, 404);
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 3);
    const order = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(order.body.order.status, 'paid');
    assert.equal(order.body.order.cancellationReason, null);
  });

  await t.test('an unpaid order cannot be cancelled once assembly started', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin, { priceMinorUnits: 70000 });
    const started = await api(app.baseUrl, `/orders/${orderId}/assembly-start`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(started.status, 200);

    const res = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'taking too long' },
    });
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /assembly has started/);
  });

  await t.test('payment still works after assembly has started', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin, { priceMinorUnits: 80000 });
    const started = await api(app.baseUrl, `/orders/${orderId}/assembly-start`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(started.status, 200);

    await payFor(alice.token, orderId);
    const order = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(order.body.order.status, 'paid');
    assert.equal(order.body.order.assemblyStarted, true);
  });
});
