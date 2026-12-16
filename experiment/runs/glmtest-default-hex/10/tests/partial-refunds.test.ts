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

test('partial refunds: money for some items without cancelling the order', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl); // msk
  const manager = await loginManager(app.baseUrl); // msk
  const support = await loginSupport(app.baseUrl); // msk
  const alice = await registerCustomer(app.baseUrl, undefined, undefined, 'msk');
  const bob = await registerCustomer(app.baseUrl, undefined, undefined, 'spb');

  /** Pays the whole order with two parts: card + PayPal (rest). */
  async function payInTwoParts(token: string, orderId: string, total: number): Promise<void> {
    const firstAmount = Math.min(200000, Math.floor(total / 2));
    const first = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token,
      body: { method: 'card', cardNumber: CARD_OK, amountMinorUnits: firstAmount },
    });
    assert.equal(first.status, 201);
    const second = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token,
      body: { method: 'paypal', paypalAccount: 'buyer@example.com' },
    });
    assert.equal(second.status, 201);
    assert.equal(second.body.orderStatus, 'paid');
    assert.equal(second.body.paidMinorUnits, total);
  }

  await t.test('a manager refunds one unit with the discount allocated proportionally', async () => {
    // 300000 x 2 = 600000 subtotal; 10% volume discount (60000); total 540000.
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 300000, stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 2);
    const placed = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token: alice.token,
      body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1' } },
    });
    const orderId = placed.body.order.id;
    await payInTwoParts(alice.token, orderId, 540000);

    const refund = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: {
        items: [{ productId: product.id, quantity: 1 }],
        reason: 'item arrived damaged',
      },
    });
    assert.equal(refund.status, 201);
    // 300000 line subtotal - proportional discount share (30000) = 270000.
    assert.equal(refund.body.refundAmountMinorUnits, 270000);
    assert.deepEqual(refund.body.items, [{ productId: product.id, quantity: 1 }]);

    // The refund is split across the two payments FIFO: card 200000, PayPal 70000.
    assert.deepEqual(
      refund.body.refunds.map((r: any) => [r.method, r.amountMinorUnits, r.status, r.reason]),
      [
        ['card', 200000, 'succeeded', 'item arrived damaged'],
        ['paypal', 70000, 'succeeded', 'item arrived damaged'],
      ],
    );
    assert.ok(refund.body.refunds.every((r: any) => r.items !== null));

    // The order is NOT cancelled and stays paid.
    const order = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(order.body.order.status, 'paid');

    // The refunded unit is back in the warehouse.
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 4);

    // The refund list shows the record and the running totals (viewing
    // payments/refunds is support/admin scope; the owner sees them too).
    const list = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: admin });
    assert.equal(list.body.refunds.length, 2);
    assert.equal(list.body.refundedMinorUnits, 270000);
  });

  await t.test('several refunds per order, capped by ordered units and paid money', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 300000, stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 2);
    const placed = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token: alice.token,
      body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1' } },
    });
    const orderId = placed.body.order.id;
    await payInTwoParts(alice.token, orderId, 540000);

    const first = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: admin,
      body: { items: [{ productId: product.id, quantity: 1 }] },
    });
    assert.equal(first.status, 201);
    assert.equal(first.body.refundAmountMinorUnits, 270000);

    const second = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: { items: [{ productId: product.id, quantity: 1 }] },
    });
    assert.equal(second.status, 201);
    assert.equal(second.body.refundAmountMinorUnits, 270000);
    // The card payment is exhausted, the whole second refund goes via PayPal.
    assert.deepEqual(
      second.body.refunds.map((r: any) => [r.method, r.amountMinorUnits]),
      [['paypal', 270000]],
    );

    // A third unit is impossible: both units are already refunded.
    const third = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: admin,
      body: { items: [{ productId: product.id, quantity: 1 }] },
    });
    assert.equal(third.status, 409);
    assert.match(third.body.error.message, /than were ordered/);

    // Both units are back in stock; total refunds equal the paid amount.
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 5);
    const list = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: admin });
    assert.equal(list.body.refundedMinorUnits, 540000);
  });

  await t.test('several items can be refunded in one request', async () => {
    const pen = await createProduct(app.baseUrl, admin, { priceMinorUnits: 100000, stock: 5 });
    const mug = await createProduct(app.baseUrl, admin, { priceMinorUnits: 150000, stock: 5 });
    await addToCart(app.baseUrl, alice.token, pen.id, 1);
    await addToCart(app.baseUrl, alice.token, mug.id, 2);
    const placed = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token: alice.token,
      body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1' } },
    });
    const orderId = placed.body.order.id;
    // subtotal 400000 minor units (4000 RUB) -> below the volume threshold: no discount.
    assert.equal(placed.body.order.totalMinorUnits, 400000);
    await payInTwoParts(alice.token, orderId, 400000);

    const refund = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: {
        items: [
          { productId: pen.id, quantity: 1 },
          { productId: mug.id, quantity: 1 },
        ],
        reason: 'partial return',
      },
    });
    assert.equal(refund.status, 201);
    // refunded subtotal 250000 with no order discount -> 250000 back.
    assert.equal(refund.body.refundAmountMinorUnits, 250000);

    const list = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: admin });
    assert.equal(list.body.refundedMinorUnits, 250000);
    // The order itself is untouched.
    const order = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(order.body.order.status, 'paid');
  });

  await t.test('refunds are region-scoped and staff-only', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 200000, stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 1);
    const placed = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token: alice.token,
      body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1' } },
    });
    const mskOrderId = placed.body.order.id;
    await payInTwoParts(alice.token, mskOrderId, 200000); // 200000 x 1: below the discount threshold

    const spbOrder = await placeOrder(app.baseUrl, bob.token, admin, {
      priceMinorUnits: 200000,
      deliveryRegion: 'spb',
    });
    await payInTwoParts(bob.token, spbOrder.orderId, 200000);

    // Customers and support can never refund items.
    const byOwner = await api(app.baseUrl, `/orders/${mskOrderId}/refund`, {
      method: 'POST',
      token: alice.token,
      body: { items: [{ productId: product.id, quantity: 1 }] },
    });
    assert.equal(byOwner.status, 403);

    const bySupport = await api(app.baseUrl, `/orders/${mskOrderId}/refund`, {
      method: 'POST',
      token: support,
      body: { items: [{ productId: product.id, quantity: 1 }] },
    });
    assert.equal(bySupport.status, 403);

    // Manager and admin of another region are denied too.
    const foreignByManager = await api(app.baseUrl, `/orders/${spbOrder.orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: { items: [{ productId: product.id, quantity: 1 }] },
    });
    assert.equal(foreignByManager.status, 403);

    const foreignByAdmin = await api(app.baseUrl, `/orders/${spbOrder.orderId}/refund`, {
      method: 'POST',
      token: admin,
      body: { items: [{ productId: product.id, quantity: 1 }] },
    });
    assert.equal(foreignByAdmin.status, 403);

    // The spb order keeps its money.
    const spbRefunds = await api(app.baseUrl, `/orders/${spbOrder.orderId}/refund`, {
      token: bob.token,
    });
    assert.equal(spbRefunds.status, 404);
  });

  await t.test('validation: unknown product, quantities, unpaid and cancelled orders', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 200000, stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 2);
    const placed = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token: alice.token,
      body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1' } },
    });
    const orderId = placed.body.order.id;

    // The order is not paid yet.
    const unpaid = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: { items: [{ productId: product.id, quantity: 1 }] },
    });
    assert.equal(unpaid.status, 409);

    await payInTwoParts(alice.token, orderId, 400000); // 200000 x 2: no discount below the threshold

    const unknownProduct = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: { items: [{ productId: '00000000-0000-4000-8000-000000000099', quantity: 1 }] },
    });
    assert.equal(unknownProduct.status, 404);

    const tooMany = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: { items: [{ productId: product.id, quantity: 3 }] },
    });
    assert.equal(tooMany.status, 409);

    const badQuantity = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: { items: [{ productId: product.id, quantity: 0 }] },
    });
    assert.equal(badQuantity.status, 400);

    const empty = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: { items: [] },
    });
    assert.equal(empty.status, 400);

    // Refunding and then cancelling: the cancelled order takes no more refunds.
    const refund = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: { items: [{ productId: product.id, quantity: 1 }] },
    });
    assert.equal(refund.status, 201);
    const cancel = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'rest is unwanted' },
    });
    assert.equal(cancel.status, 200);
    const afterCancel = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: manager,
      body: { items: [{ productId: product.id, quantity: 1 }] },
    });
    assert.equal(afterCancel.status, 409);
  });

  await t.test('a delivered order can be partially refunded too', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 200000, stock: 4 });
    await addToCart(app.baseUrl, alice.token, product.id, 1);
    const placed = await api(app.baseUrl, '/orders', {
      method: 'POST',
      token: alice.token,
      body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1' } },
    });
    const orderId = placed.body.order.id;
    await payInTwoParts(alice.token, orderId, 200000); // no discount below the threshold
    await api(app.baseUrl, `/orders/${orderId}/deliver`, { method: 'POST', token: admin });

    const refund = await api(app.baseUrl, `/orders/${orderId}/refund`, {
      method: 'POST',
      token: admin,
      body: { items: [{ productId: product.id, quantity: 1 }], reason: 'returned after delivery' },
    });
    assert.equal(refund.status, 201);
    assert.equal(refund.body.orderStatus, 'delivered');
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 4);
  });
});
