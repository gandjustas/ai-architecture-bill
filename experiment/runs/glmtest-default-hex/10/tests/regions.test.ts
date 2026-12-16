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

test('regions: staff access is scoped to the order delivery region', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  // Staff accounts are seeded in the default region (msk).
  const admin = await loginAdmin(app.baseUrl);
  const manager = await loginManager(app.baseUrl);
  const support = await loginSupport(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl, undefined, undefined, 'msk');
  const bob = await registerCustomer(app.baseUrl, undefined, undefined, 'spb');

  const aliceOrder = await placeOrder(app.baseUrl, alice.token, admin, {
    priceMinorUnits: 50000, // msk delivery (helper default)
  });
  const bobOrder = await placeOrder(app.baseUrl, bob.token, admin, {
    priceMinorUnits: 60000,
    deliveryRegion: 'spb',
    deliveryAddress: 'Nevsky Prospect 10',
  });

  await t.test('an order carries the delivery region and address from checkout', async () => {
    const aliceView = await api(app.baseUrl, `/orders/${aliceOrder.orderId}`, { token: alice.token });
    assert.equal(aliceView.body.order.deliveryRegion, 'msk');
    assert.equal(aliceView.body.order.deliveryAddress, 'Tverskaya 1, apt. 2');

    const bobView = await api(app.baseUrl, `/orders/${bobOrder.orderId}`, { token: bob.token });
    assert.equal(bobView.body.order.deliveryRegion, 'spb');
    assert.equal(bobView.body.order.deliveryAddress, 'Nevsky Prospect 10');
  });

  await t.test('a customer still sees only their own orders, in any region', async () => {
    const res = await api(app.baseUrl, '/orders', { token: alice.token });
    assert.equal(res.body.orders.length, 1);
    assert.equal(res.body.orders[0].id, aliceOrder.orderId);
  });

  await t.test('manager and admin see only orders of their own region', async () => {
    for (const token of [manager, admin]) {
      const res = await api(app.baseUrl, '/orders', { token });
      assert.equal(res.status, 200);
      assert.equal(res.body.orders.length, 1);
      assert.equal(res.body.orders[0].id, aliceOrder.orderId);
      assert.equal(res.body.orders[0].deliveryRegion, 'msk');
    }
  });

  await t.test('staff cannot read orders of another region', async () => {
    for (const token of [manager, admin, support]) {
      const res = await api(app.baseUrl, `/orders/${bobOrder.orderId}`, { token });
      assert.equal(res.status, 403, `staff member must be denied a foreign-region order`);
    }
  });

  await t.test('support sees payments only of their own region', async () => {
    // Alice (msk) pays her order; support (msk) can view the payment.
    const pay = await api(app.baseUrl, `/orders/${aliceOrder.orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(pay.status, 201);

    const ownRegion = await api(app.baseUrl, `/orders/${aliceOrder.orderId}/payment`, {
      token: support,
    });
    assert.equal(ownRegion.status, 200);
    assert.equal(ownRegion.body.payments[0].status, 'succeeded');

    // Bob (spb) pays his order; support (msk) is denied.
    const bobPay = await api(app.baseUrl, `/orders/${bobOrder.orderId}/payment`, {
      method: 'POST',
      token: bob.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(bobPay.status, 201);

    const foreignRegion = await api(app.baseUrl, `/orders/${bobOrder.orderId}/payment`, {
      token: support,
    });
    assert.equal(foreignRegion.status, 403);
  });

  await t.test('admin can cancel only orders of their own region', async () => {
    // Bob's spb order is paid: admin (msk) cannot cancel it.
    const foreign = await api(app.baseUrl, `/orders/${bobOrder.orderId}/cancel`, {
      method: 'POST',
      token: admin,
      body: { reason: 'out of region' },
    });
    assert.equal(foreign.status, 403);
    const bobOrderView = await api(app.baseUrl, `/orders/${bobOrder.orderId}`, { token: bob.token });
    assert.equal(bobOrderView.body.order.status, 'paid');

    // The owner cancels their own order regardless of its region.
    const byOwner = await api(app.baseUrl, `/orders/${bobOrder.orderId}/cancel`, {
      method: 'POST',
      token: bob.token,
      body: { reason: 'changed my mind' },
    });
    assert.equal(byOwner.status, 200);

    // Admin cancels an order of their own region (msk).
    const ownRegion = await placeOrder(app.baseUrl, alice.token, admin, { priceMinorUnits: 55000 });
    const byAdmin = await api(app.baseUrl, `/orders/${ownRegion.orderId}/cancel`, {
      method: 'POST',
      token: admin,
      body: { reason: 'fraud suspected' },
    });
    assert.equal(byAdmin.status, 200);
    assert.equal(byAdmin.body.order.status, 'cancelled');
  });

  await t.test('fulfillment (assembly, delivery) is region-scoped as well', async () => {
    const order = await placeOrder(app.baseUrl, bob.token, admin, {
      priceMinorUnits: 70000,
      deliveryRegion: 'spb',
    });
    await api(app.baseUrl, `/orders/${order.orderId}/payment`, {
      method: 'POST',
      token: bob.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });

    const assembly = await api(app.baseUrl, `/orders/${order.orderId}/assembly-start`, {
      method: 'POST',
      token: admin, // msk admin, spb order
    });
    assert.equal(assembly.status, 403);

    const deliver = await api(app.baseUrl, `/orders/${order.orderId}/deliver`, {
      method: 'POST',
      token: admin,
    });
    assert.equal(deliver.status, 403);
  });

  await t.test('checkout requires a delivery address with a valid region', async () => {
    const product = await createProduct(app.baseUrl, admin, { stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 1);

    const missing = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token: alice.token,
      body: {},
    });
    assert.equal(missing.status, 400);

    const badRegion = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token: alice.token,
      body: { deliveryAddress: { region: 'paris', address: 'Rue 1' } },
    });
    assert.equal(badRegion.status, 400);

    const noAddress = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token: alice.token,
      body: { deliveryAddress: { region: 'msk' } },
    });
    assert.equal(noAddress.status, 400);
  });

  await t.test('registration requires a valid region', async () => {
    const noRegion = await api(app.baseUrl, '/auth/register', {
      method: 'POST',
      body: { email: 'noregion@example.com', password: 'password123' },
    });
    assert.equal(noRegion.status, 400);

    const me = await api(app.baseUrl, '/auth/me', { token: alice.token });
    assert.equal(me.body.user.region, 'msk');
  });
});
