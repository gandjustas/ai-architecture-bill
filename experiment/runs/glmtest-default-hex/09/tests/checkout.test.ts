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

test('checkout: order from cart with stock deduction', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const customer = await registerCustomer(app.baseUrl);

  await t.test('checkout creates a pending order with correct totals in minor units', async () => {
    const keyboard = await createProduct(app.baseUrl, admin, {
      title: 'Keyboard',
      priceMinorUnits: 349900,
      stock: 20,
    });
    const mouse = await createProduct(app.baseUrl, admin, {
      title: 'Mouse',
      priceMinorUnits: 199000,
      stock: 20,
    });
    await addToCart(app.baseUrl, customer.token, keyboard.id, 2);
    await addToCart(app.baseUrl, customer.token, mouse.id, 1);

    const res = await api(app.baseUrl, '/orders', { method: 'POST', token: customer.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    assert.equal(res.status, 201);
    const order = res.body.order;
    assert.equal(order.status, 'pending');
    assert.ok(typeof order.userId === 'string' && order.userId.length > 0, 'order has an owner');
    assert.equal(order.currency, 'RUB');
    assert.equal(order.items.length, 2);
    const kb = order.items.find((i: any) => i.title === 'Keyboard');
    assert.equal(kb.unitPriceMinorUnits, 349900);
    assert.equal(kb.quantity, 2);
    // 349900*2 + 199000 = 898800; above 5000 RUB -> 10% volume discount.
    assert.equal(order.subtotalMinorUnits, 898800);
    assert.deepEqual(order.discount, { percent: 10, amountMinorUnits: 89880, source: 'volume' });
    assert.equal(order.totalMinorUnits, 808920);
  });

  await t.test('stock is deducted after checkout', async () => {
    const product = await createProduct(app.baseUrl, admin, { stock: 10 });
    await addToCart(app.baseUrl, customer.token, product.id, 4);
    const res = await api(app.baseUrl, '/orders', { method: 'POST', token: customer.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    assert.equal(res.status, 201);

    const after = await api(app.baseUrl, `/products/${product.id}`);
    assert.equal(after.body.product.stock, 6);
  });

  await t.test('the cart is cleared after checkout', async () => {
    const product = await createProduct(app.baseUrl, admin, { stock: 10 });
    await addToCart(app.baseUrl, customer.token, product.id, 1);
    const res = await api(app.baseUrl, '/orders', { method: 'POST', token: customer.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    assert.equal(res.status, 201);

    const cart = await api(app.baseUrl, '/cart', { token: customer.token });
    assert.deepEqual(cart.body.cart.items, []);
    assert.deepEqual(cart.body.cart.totals, []);
  });

  await t.test('checkout with an empty cart fails with 409', async () => {
    const res = await api(app.baseUrl, '/orders', { method: 'POST', token: customer.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    assert.equal(res.status, 409);
  });

  await t.test('checkout fails atomically when stock became insufficient', async () => {
    const product = await createProduct(app.baseUrl, admin, { stock: 3 });
    await addToCart(app.baseUrl, customer.token, product.id, 2);

    const ordersBefore = await api(app.baseUrl, '/orders', { token: customer.token });
    const orderCountBefore = ordersBefore.body.orders.length;

    // Admin shrinks stock below the cart quantity after the item was added.
    const patched = await api(app.baseUrl, `/products/${product.id}`, {
      method: 'PATCH',
      token: admin,
      body: { stock: 1 },
    });
    assert.equal(patched.status, 200);

    const res = await api(app.baseUrl, '/orders', { method: 'POST', token: customer.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    assert.equal(res.status, 409);

    // No stock was taken and no order appeared.
    const after = await api(app.baseUrl, `/products/${product.id}`);
    assert.equal(after.body.product.stock, 1);
    const ordersAfter = await api(app.baseUrl, '/orders', { token: customer.token });
    assert.equal(ordersAfter.body.orders.length, orderCountBefore);

    // The cart survived the failed attempt.
    const cart = await api(app.baseUrl, '/cart', { token: customer.token });
    assert.equal(cart.body.cart.items.length, 1);
  });

  await t.test('checkout requires authentication', async () => {
    const res = await api(app.baseUrl, '/orders', { method: 'POST' });
    assert.equal(res.status, 401);
  });

  await t.test('order items keep the price snapshot even if the price changes later', async () => {
    // A fresh customer: earlier subtests may have left items in the shared cart.
    const shopper = await registerCustomer(app.baseUrl);
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 100000, stock: 10 });
    await addToCart(app.baseUrl, shopper.token, product.id, 1);
    const placed = await api(app.baseUrl, '/orders', { method: 'POST', token: shopper.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    assert.equal(placed.status, 201);
    const orderId = placed.body.order.id;

    await api(app.baseUrl, `/products/${product.id}`, {
      method: 'PATCH',
      token: admin,
      body: { priceMinorUnits: 500000 },
    });

    const order = await api(app.baseUrl, `/orders/${orderId}`, { token: shopper.token });
    assert.equal(order.body.order.items[0].unitPriceMinorUnits, 100000);
    assert.equal(order.body.order.totalMinorUnits, 100000);
  });
});
