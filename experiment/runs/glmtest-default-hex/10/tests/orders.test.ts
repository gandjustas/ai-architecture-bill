import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addToCart,
  api,
  createProduct,
  loginAdmin,
  registerCustomer,
  startApp,
} from './helpers';

test('orders: visibility and cancellation with stock restore', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl);
  const bob = await registerCustomer(app.baseUrl);

  let aliceOrderId = '';
  let aliceProductId = '';

  async function checkoutAs(token: string): Promise<{ order: any; productId: string }> {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 70000, stock: 10 });
    await addToCart(app.baseUrl, token, product.id, 2);
    const res = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token,
      body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } },
    });
    assert.equal(res.status, 201);
    return { order: res.body.order, productId: product.id };
  }

  await t.test('a customer sees only their own orders', async () => {
    const aliceCheckout = await checkoutAs(alice.token);
    const bobCheckout = await checkoutAs(bob.token);
    aliceOrderId = aliceCheckout.order.id;
    aliceProductId = aliceCheckout.productId;

    const aliceList = await api(app.baseUrl, '/orders', { token: alice.token });
    assert.equal(aliceList.status, 200);
    assert.equal(aliceList.body.orders.length, 1);
    assert.equal(aliceList.body.orders[0].id, aliceOrderId);

    const bobList = await api(app.baseUrl, '/orders', { token: bob.token });
    assert.equal(bobList.body.orders.length, 1);
    assert.equal(bobList.body.orders[0].id, bobCheckout.order.id);
  });

  await t.test('an administrator sees all orders', async () => {
    const res = await api(app.baseUrl, '/orders', { token: admin });
    assert.equal(res.status, 200);
    assert.equal(res.body.orders.length, 2);
    const userIds = new Set(res.body.orders.map((o: any) => o.userId));
    assert.equal(userIds.size, 2);
  });

  await t.test('reading someone else\'s order is forbidden, admin can read any', async () => {
    const forbidden = await api(app.baseUrl, `/orders/${aliceOrderId}`, { token: bob.token });
    assert.equal(forbidden.status, 403);

    const adminView = await api(app.baseUrl, `/orders/${aliceOrderId}`, { token: admin });
    assert.equal(adminView.status, 200);
    assert.equal(adminView.body.order.id, aliceOrderId);
  });

  await t.test('cancelling an unpaid order restores the stock', async () => {
    const stockBefore = (
      await api(app.baseUrl, `/products/${aliceProductId}`)
    ).body.product.stock;
    assert.equal(stockBefore, 8); // 10 - 2 reserved by checkout

    const res = await api(app.baseUrl, `/orders/${aliceOrderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'changed my mind' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.order.status, 'cancelled');
    assert.equal(res.body.order.cancellationReason, 'changed my mind');

    const stockAfter = (await api(app.baseUrl, `/products/${aliceProductId}`)).body.product.stock;
    assert.equal(stockAfter, 10);
  });

  await t.test('an already cancelled order cannot be cancelled again', async () => {
    const res = await api(app.baseUrl, `/orders/${aliceOrderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'again' },
    });
    assert.equal(res.status, 409);
  });

  await t.test('only the owner (or admin) can cancel an order', async () => {
    const { order } = await checkoutAs(bob.token);
    const foreign = await api(app.baseUrl, `/orders/${order.id}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'not mine' },
    });
    assert.equal(foreign.status, 403);

    const byAdmin = await api(app.baseUrl, `/orders/${order.id}/cancel`, {
      method: 'POST',
      token: admin,
      body: { reason: 'fraud suspected' },
    });
    assert.equal(byAdmin.status, 200);
    assert.equal(byAdmin.body.order.status, 'cancelled');
  });

  await t.test('cancelling a missing order returns 404', async () => {
    const res = await api(app.baseUrl, '/orders/00000000-0000-4000-8000-000000000009/cancel', {
      method: 'POST',
      token: alice.token,
    });
    assert.equal(res.status, 404);
  });

  await t.test('order routes require authentication', async () => {
    const list = await api(app.baseUrl, '/orders');
    assert.equal(list.status, 401);
  });
});
