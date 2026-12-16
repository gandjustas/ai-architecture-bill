import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addToCart,
  api,
  CARD_OK,
  createProduct,
  loginAdmin,
  registerCustomer,
  startApp,
} from './helpers';

test('discounts: order total with volume discount and promo codes', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl);

  async function checkoutCart(
    token: string,
    lines: Array<{ productId: string; quantity: number }>,
    promoCode?: string,
  ): Promise<any> {
    for (const line of lines) {
      await addToCart(app.baseUrl, token, line.productId, line.quantity);
    }
    const res = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token,
      body: {
        promoCode,
        deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' },
      },
    });
    assert.equal(res.status, 201, `checkout failed: ${JSON.stringify(res.body)}`);
    return res.body.order;
  }

  await t.test('an order above 5000 RUB gets a 10% volume discount', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 300000, stock: 5 });
    const order = await checkoutCart(alice.token, [{ productId: product.id, quantity: 2 }]);

    assert.equal(order.subtotalMinorUnits, 600000);
    assert.deepEqual(order.discount, { percent: 10, amountMinorUnits: 60000, source: 'volume' });
    assert.equal(order.totalMinorUnits, 540000);
  });

  await t.test('an order of exactly 5000 RUB gets no discount (strictly greater)', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 500000, stock: 3 });
    const order = await checkoutCart(alice.token, [{ productId: product.id, quantity: 1 }]);

    assert.equal(order.subtotalMinorUnits, 500000);
    assert.equal(order.discount, null);
    assert.equal(order.totalMinorUnits, 500000);
  });

  await t.test('promo SALE20 gives 20% and wins over the volume discount without stacking', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 300000, stock: 5 });
    const order = await checkoutCart(
      alice.token,
      [{ productId: product.id, quantity: 2 }],
      'SALE20',
    );

    assert.equal(order.subtotalMinorUnits, 600000);
    assert.deepEqual(order.discount, { percent: 20, amountMinorUnits: 120000, source: 'promo' });
    assert.equal(order.totalMinorUnits, 480000);
  });

  await t.test('unknown promo codes are ignored (other rules still apply)', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 300000, stock: 5 });
    const order = await checkoutCart(
      alice.token,
      [{ productId: product.id, quantity: 2 }],
      'SAVE50',
    );

    assert.equal(order.subtotalMinorUnits, 600000);
    assert.deepEqual(order.discount, { percent: 10, amountMinorUnits: 60000, source: 'volume' });
    assert.equal(order.totalMinorUnits, 540000);
  });

  await t.test('the volume threshold does not apply to USD orders, the promo does', async () => {
    const product = await createProduct(app.baseUrl, admin, {
      priceMinorUnits: 600000, // $6000: would qualify in RUB, but the threshold is in rubles
      currency: 'USD',
      stock: 3,
    });

    const withoutPromo = await checkoutCart(alice.token, [{ productId: product.id, quantity: 1 }]);
    assert.equal(withoutPromo.discount, null);
    assert.equal(withoutPromo.totalMinorUnits, 600000);

    const withPromo = await checkoutCart(
      alice.token,
      [{ productId: product.id, quantity: 1 }],
      'sale20', // case-insensitive
    );
    assert.deepEqual(withPromo.discount, { percent: 20, amountMinorUnits: 120000, source: 'promo' });
    assert.equal(withPromo.totalMinorUnits, 480000);
  });

  await t.test('payment, refund and the minimum rule work with the discounted total', async () => {
    // Minimum rule: 105 RUB subtotal with SALE20 -> 84 RUB payable -> below 100 RUB.
    const cheap = await createProduct(app.baseUrl, admin, { priceMinorUnits: 10500, stock: 4 });
    const small = await checkoutCart(alice.token, [{ productId: cheap.id, quantity: 1 }], 'SALE20');
    assert.equal(small.totalMinorUnits, 8400);

    const rejected = await api(app.baseUrl, `/orders/${small.id}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(rejected.status, 400);
    assert.match(rejected.body.error.message, /84\.00 RUB is below the minimum charge amount of 100\.00 RUB/);

    // The unpayable discounted order can still be cancelled.
    const cancelSmall = await api(app.baseUrl, `/orders/${small.id}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'too cheap to live' },
    });
    assert.equal(cancelSmall.status, 200);
    assert.equal((await api(app.baseUrl, `/products/${cheap.id}`)).body.product.stock, 4);

    // Payment and refund use the discounted amount.
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 300000, stock: 5 });
    const order = await checkoutCart(
      alice.token,
      [{ productId: product.id, quantity: 2 }],
      'SALE20',
    );
    assert.equal(order.totalMinorUnits, 480000);

    const pay = await api(app.baseUrl, `/orders/${order.id}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(pay.status, 201);
    assert.equal(pay.body.payment.amountMinorUnits, 480000);

    const cancel = await api(app.baseUrl, `/orders/${order.id}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'promo was a mistake' },
    });
    assert.equal(cancel.status, 200);

    const refund = await api(app.baseUrl, `/orders/${order.id}/refund`, { token: alice.token });
    assert.equal(refund.status, 200);
    assert.equal(refund.body.refunds[0].amountMinorUnits, 480000);
    assert.equal(refund.body.refunds[0].currency, 'RUB');
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 5);
  });
});
