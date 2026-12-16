import assert from 'node:assert/strict';
import test from 'node:test';
import { api, createProduct, loginAdmin, registerCustomer, startApp } from './helpers';

test('catalog: products with price in minor units, currency and stock', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const customer = await registerCustomer(app.baseUrl);

  await t.test('only admins can create products', async () => {
    const anonymous = await api(app.baseUrl, '/products', {
      method: 'POST',
      body: { title: 'X', priceMinorUnits: 100, currency: 'RUB', stock: 1 },
    });
    assert.equal(anonymous.status, 401);

    const customerAttempt = await api(app.baseUrl, '/products', {
      method: 'POST',
      token: customer.token,
      body: { title: 'X', priceMinorUnits: 100, currency: 'RUB', stock: 1 },
    });
    assert.equal(customerAttempt.status, 403);
  });

  await t.test('admin creates a product and it appears in the catalog', async () => {
    const created = await api(app.baseUrl, '/products', {
      method: 'POST',
      token: admin,
      body: { title: 'Coffee beans', priceMinorUnits: 129900, currency: 'RUB', stock: 25 },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.product.title, 'Coffee beans');
    assert.equal(created.body.product.priceMinorUnits, 129900);
    assert.equal(created.body.product.currency, 'RUB');
    assert.equal(created.body.product.stock, 25);

    const list = await api(app.baseUrl, '/products');
    assert.equal(list.status, 200);
    const found = list.body.products.find((p: any) => p.id === created.body.product.id);
    assert.ok(found, 'created product should be listed');
    assert.equal(found.priceMinorUnits, 129900);
    assert.equal(found.currency, 'RUB');
  });

  await t.test('products can be priced in USD and EUR', async () => {
    const usd = await createProduct(app.baseUrl, admin, { priceMinorUnits: 1999, currency: 'USD' });
    assert.equal(usd.currency, 'USD');
    const eur = await createProduct(app.baseUrl, admin, { priceMinorUnits: 2499, currency: 'EUR' });
    assert.equal(eur.currency, 'EUR');
  });

  await t.test('catalog is publicly readable', async () => {
    const res = await api(app.baseUrl, '/products');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.products));
  });

  await t.test('product validation: price, stock, title, currency', async () => {
    const negative = await api(app.baseUrl, '/products', {
      method: 'POST',
      token: admin,
      body: { title: 'X', priceMinorUnits: -1, currency: 'RUB', stock: 1 },
    });
    assert.equal(negative.status, 400);

    const fractional = await api(app.baseUrl, '/products', {
      method: 'POST',
      token: admin,
      body: { title: 'X', priceMinorUnits: 10.5, currency: 'RUB', stock: 1 },
    });
    assert.equal(fractional.status, 400);

    const emptyTitle = await api(app.baseUrl, '/products', {
      method: 'POST',
      token: admin,
      body: { title: '', priceMinorUnits: 100, currency: 'RUB', stock: 1 },
    });
    assert.equal(emptyTitle.status, 400);

    const negativeStock = await api(app.baseUrl, '/products', {
      method: 'POST',
      token: admin,
      body: { title: 'X', priceMinorUnits: 100, currency: 'RUB', stock: -3 },
    });
    assert.equal(negativeStock.status, 400);

    const badCurrency = await api(app.baseUrl, '/products', {
      method: 'POST',
      token: admin,
      body: { title: 'X', priceMinorUnits: 100, currency: 'GBP', stock: 1 },
    });
    assert.equal(badCurrency.status, 400);

    const missingCurrency = await api(app.baseUrl, '/products', {
      method: 'POST',
      token: admin,
      body: { title: 'X', priceMinorUnits: 100, stock: 1 },
    });
    assert.equal(missingCurrency.status, 400);
  });

  await t.test('admin can update price, currency and stock', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 5000, stock: 7 });
    const res = await api(app.baseUrl, `/products/${product.id}`, {
      method: 'PATCH',
      token: admin,
      body: { priceMinorUnits: 6500, currency: 'USD', stock: 3 },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.product.priceMinorUnits, 6500);
    assert.equal(res.body.product.currency, 'USD');
    assert.equal(res.body.product.stock, 3);

    const fetched = await api(app.baseUrl, `/products/${product.id}`);
    assert.equal(fetched.body.product.priceMinorUnits, 6500);
    assert.equal(fetched.body.product.currency, 'USD');
  });

  await t.test('customer cannot update products', async () => {
    const product = await createProduct(app.baseUrl, admin);
    const res = await api(app.baseUrl, `/products/${product.id}`, {
      method: 'PATCH',
      token: customer.token,
      body: { stock: 0 },
    });
    assert.equal(res.status, 403);
  });

  await t.test('updating a missing product returns 404', async () => {
    const res = await api(app.baseUrl, '/products/00000000-0000-4000-8000-000000000000', {
      method: 'PATCH',
      token: admin,
      body: { stock: 1 },
    });
    assert.equal(res.status, 404);
  });
});
