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

test('cart: per-customer cart with per-currency totals', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const customer = await registerCustomer(app.baseUrl);

  await t.test('cart requires authentication', async () => {
    const res = await api(app.baseUrl, '/cart');
    assert.equal(res.status, 401);
  });

  await t.test('a fresh cart is empty with no totals', async () => {
    const res = await api(app.baseUrl, '/cart', { token: customer.token });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.cart.items, []);
    assert.deepEqual(res.body.cart.totals, []);
  });

  await t.test('adding items builds the cart with line totals', async () => {
    const tea = await createProduct(app.baseUrl, admin, { title: 'Tea', priceMinorUnits: 25000, stock: 50 });
    const coffee = await createProduct(app.baseUrl, admin, { title: 'Coffee', priceMinorUnits: 40000, stock: 50 });

    const teaRes = await api(app.baseUrl, '/cart/items', {
      method: 'POST',
      token: customer.token,
      body: { productId: tea.id, quantity: 2 },
    });
    assert.equal(teaRes.status, 201);

    const coffeeRes = await api(app.baseUrl, '/cart/items', {
      method: 'POST',
      token: customer.token,
      body: { productId: coffee.id, quantity: 1 },
    });
    assert.equal(coffeeRes.status, 201);

    const cart = await api(app.baseUrl, '/cart', { token: customer.token });
    assert.equal(cart.status, 200);
    assert.equal(cart.body.cart.items.length, 2);
    const teaLine = cart.body.cart.items.find((i: any) => i.productId === tea.id);
    assert.equal(teaLine.title, 'Tea');
    assert.equal(teaLine.unitPriceMinorUnits, 25000);
    assert.equal(teaLine.currency, 'RUB');
    assert.equal(teaLine.quantity, 2);
    assert.equal(teaLine.lineTotalMinorUnits, 50000);
    assert.equal(cart.body.cart.totals.length, 1);
    assert.deepEqual(cart.body.cart.totals[0], { currency: 'RUB', amountMinorUnits: 90000 });
  });

  await t.test('a cart may hold several currencies; totals are grouped per currency', async () => {
    const usdItem = await createProduct(app.baseUrl, admin, { priceMinorUnits: 1500, currency: 'USD', stock: 20 });
    const eurItem = await createProduct(app.baseUrl, admin, { priceMinorUnits: 2500, currency: 'EUR', stock: 20 });
    await addToCart(app.baseUrl, customer.token, usdItem.id, 2); // 3000 usd cents
    await addToCart(app.baseUrl, customer.token, eurItem.id, 1); // 2500 eur cents

    const cart = await api(app.baseUrl, '/cart', { token: customer.token });
    assert.equal(cart.body.cart.totals.length, 3); // RUB from earlier subtests + USD + EUR
    const usdTotal = cart.body.cart.totals.find((t: any) => t.currency === 'USD');
    const eurTotal = cart.body.cart.totals.find((t: any) => t.currency === 'EUR');
    assert.equal(usdTotal.amountMinorUnits, 3000);
    assert.equal(eurTotal.amountMinorUnits, 2500);
  });

  await t.test('adding the same product twice merges quantities', async () => {
    const product = await createProduct(app.baseUrl, admin, { stock: 30 });
    await addToCart(app.baseUrl, customer.token, product.id, 1);
    await addToCart(app.baseUrl, customer.token, product.id, 2);
    const cart = await api(app.baseUrl, '/cart', { token: customer.token });
    const line = cart.body.cart.items.find((i: any) => i.productId === product.id);
    assert.ok(line);
    assert.equal(line.quantity, 3);
  });

  await t.test('adding an unknown product fails with 404', async () => {
    const res = await api(app.baseUrl, '/cart/items', {
      method: 'POST',
      token: customer.token,
      body: { productId: '00000000-0000-4000-8000-000000000001', quantity: 1 },
    });
    assert.equal(res.status, 404);
  });

  await t.test('adding a non-positive or fractional quantity fails with 400', async () => {
    const product = await createProduct(app.baseUrl, admin);
    const zero = await api(app.baseUrl, '/cart/items', {
      method: 'POST',
      token: customer.token,
      body: { productId: product.id, quantity: 0 },
    });
    assert.equal(zero.status, 400);

    const negative = await api(app.baseUrl, '/cart/items', {
      method: 'POST',
      token: customer.token,
      body: { productId: product.id, quantity: -2 },
    });
    assert.equal(negative.status, 400);

    const fractional = await api(app.baseUrl, '/cart/items', {
      method: 'POST',
      token: customer.token,
      body: { productId: product.id, quantity: 1.5 },
    });
    assert.equal(fractional.status, 400);
  });

  await t.test('adding more than the available stock fails with 409', async () => {
    const product = await createProduct(app.baseUrl, admin, { stock: 3 });
    const res = await api(app.baseUrl, '/cart/items', {
      method: 'POST',
      token: customer.token,
      body: { productId: product.id, quantity: 4 },
    });
    assert.equal(res.status, 409);
  });

  await t.test('a line can be removed from the cart', async () => {
    const product = await createProduct(app.baseUrl, admin, { stock: 10 });
    await addToCart(app.baseUrl, customer.token, product.id, 1);
    const removed = await api(app.baseUrl, `/cart/items/${product.id}`, {
      method: 'DELETE',
      token: customer.token,
    });
    assert.equal(removed.status, 200);
    const remaining = removed.body.cart.items.filter((i: any) => i.productId === product.id);
    assert.equal(remaining.length, 0);

    const removeAgain = await api(app.baseUrl, `/cart/items/${product.id}`, {
      method: 'DELETE',
      token: customer.token,
    });
    assert.equal(removeAgain.status, 404);
  });

  await t.test('carts are isolated per customer', async () => {
    const other = await registerCustomer(app.baseUrl);
    const product = await createProduct(app.baseUrl, admin);
    await addToCart(app.baseUrl, customer.token, product.id, 2);

    const otherCart = await api(app.baseUrl, '/cart', { token: other.token });
    assert.equal(otherCart.body.cart.items.length, 0);
  });
});
