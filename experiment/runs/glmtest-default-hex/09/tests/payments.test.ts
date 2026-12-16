import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addToCart,
  api,
  CARD_DECLINED,
  CARD_INVALID,
  CARD_OK,
  createProduct,
  loginAdmin,
  PAYPAL_DECLINED,
  PAYPAL_INVALID,
  PAYPAL_OK,
  placeOrder,
  registerCustomer,
  startApp,
} from './helpers';

test('payments: minimum charge amount (100 RUB / 2 USD / 2 EUR)', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl);

  await t.test('an order below 100 RUB cannot be paid', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 5000, // 50 RUB
    });

    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, /below the minimum charge amount of 100\.00 RUB/);

    // The order stays pending and no payment attempt was recorded.
    const order = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(order.body.order.status, 'pending');
    const payment = await api(app.baseUrl, `/orders/${orderId}/payment`, { token: alice.token });
    assert.equal(payment.status, 200);
    assert.deepEqual(payment.body.payments, []);
    assert.equal(payment.body.paidMinorUnits, 0);
  });

  await t.test('an order of exactly 100 RUB can be paid (boundary)', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 10000, // exactly 100 RUB
    });

    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.payment.status, 'succeeded');
    assert.equal(res.body.orderStatus, 'paid');
  });

  await t.test('a $1 order cannot be paid but a $2 order can', async () => {
    const tooSmall = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 100, // $1.00
      currency: 'USD',
    });
    const rejected = await api(app.baseUrl, `/orders/${tooSmall.orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(rejected.status, 400);
    assert.match(rejected.body.error.message, /minimum charge amount of 2\.00 USD/);

    const ok = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 200, // exactly $2.00
      currency: 'USD',
    });
    const paid = await api(app.baseUrl, `/orders/${ok.orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(paid.status, 201);
    assert.equal(paid.body.payment.currency, 'USD');
  });

  await t.test('a €1.99 order cannot be paid', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 199, // €1.99
      currency: 'EUR',
    });
    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'paypal', paypalAccount: PAYPAL_OK },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, /minimum charge amount of 2\.00 EUR/);
  });

  await t.test('the minimum applies to administrators as well', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 9900, // 99 RUB
    });
    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: admin,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(res.status, 400);
  });

  await t.test('an unpayable order can still be cancelled with stock restore', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 5000, stock: 4 });
    await addToCart(app.baseUrl, alice.token, product.id, 1);
    const placed = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    assert.equal(placed.status, 201);
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 3);

    const cancel = await api(app.baseUrl, `/orders/${placed.body.order.id}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'too expensive' },
    });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.order.status, 'cancelled');
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 4);
  });
});

test('payments: paying orders with a card (stub gateway)', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl);
  const bob = await registerCustomer(app.baseUrl);

  await t.test('a pending order can be paid with a valid card', async () => {
    const { orderId, total } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 250000,
      quantity: 3,
    });
    // 750000 subtotal -> above 5000 RUB -> 10% discount -> 675000 payable.
    assert.equal(total, 675000);

    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.payment.status, 'succeeded');
    assert.equal(res.body.payment.method, 'card');
    assert.equal(res.body.payment.amountMinorUnits, 675000);
    assert.ok(res.body.payment.transactionId);
    assert.equal(res.body.orderStatus, 'paid');

    const order = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(order.body.order.status, 'paid');
  });

  await t.test('paying an already paid order conflicts', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });

    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(res.status, 409);
  });

  await t.test('a declined card keeps the order pending and allows retry', async () => {
    const product = await createProduct(app.baseUrl, admin, { stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 1);
    const placed = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    const orderId = placed.body.order.id;

    const declined = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_DECLINED },
    });
    assert.equal(declined.status, 201);
    assert.equal(declined.body.payment.status, 'failed');
    assert.equal(declined.body.payment.method, 'card');
    assert.equal(declined.body.payment.failureReason, 'card_declined');
    assert.equal(declined.body.orderStatus, 'pending');

    // The order stays pending and the stock stays reserved.
    const order = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(order.body.order.status, 'pending');
    const stock = (await api(app.baseUrl, `/products/${product.id}`)).body.product.stock;
    assert.equal(stock, 4);

    // The failed attempt is recorded and visible.
    const paymentView = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      token: alice.token,
    });
    assert.equal(paymentView.status, 200);
    assert.equal(paymentView.body.payments[0].status, 'failed');
    assert.equal(paymentView.body.paidMinorUnits, 0);

    // A retry with a good card succeeds.
    const retry = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(retry.status, 201);
    assert.equal(retry.body.payment.status, 'succeeded');
    assert.equal(retry.body.orderStatus, 'paid');
  });

  await t.test('an invalid card number is rejected before the gateway', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_INVALID },
    });
    assert.equal(res.status, 400);
  });

  await t.test('a cancelled order cannot be paid', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    const cancelled = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'changed my mind' },
    });
    assert.equal(cancelled.status, 200);

    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(res.status, 409);
  });

  await t.test('paying someone else\'s order is forbidden', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: bob.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(res.status, 403);
  });

  await t.test('paying a missing order returns 404', async () => {
    const res = await api(app.baseUrl, '/orders/00000000-0000-4000-8000-000000000002/payment', {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(res.status, 404);
  });

  await t.test('payment requires authentication and an explicit method', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);

    const noAuth = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(noAuth.status, 401);

    const noMethod = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { cardNumber: CARD_OK },
    });
    assert.equal(noMethod.status, 400);

    const unknownMethod = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'crypto', cardNumber: CARD_OK },
    });
    assert.equal(unknownMethod.status, 400);
  });
});

test('payments: paying orders via PayPal (stub gateway)', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl);

  await t.test('a pending order can be paid with a PayPal account', async () => {
    const { orderId, total } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 120000,
      quantity: 2,
    });
    assert.equal(total, 240000);

    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'paypal', paypalAccount: PAYPAL_OK },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.payment.status, 'succeeded');
    assert.equal(res.body.payment.method, 'paypal');
    assert.equal(res.body.payment.amountMinorUnits, 240000);
    assert.ok(
      typeof res.body.payment.transactionId === 'string' &&
        res.body.payment.transactionId.startsWith('PAYPAL-'),
      'paypal capture id is stored as the transaction reference',
    );
    assert.equal(res.body.orderStatus, 'paid');

    const order = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(order.body.order.status, 'paid');
  });

  await t.test('a declined PayPal account keeps the order pending; card retry succeeds', async () => {
    const product = await createProduct(app.baseUrl, admin, { stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 1);
    const placed = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    const orderId = placed.body.order.id;

    const declined = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'paypal', paypalAccount: PAYPAL_DECLINED },
    });
    assert.equal(declined.status, 201);
    assert.equal(declined.body.payment.status, 'failed');
    assert.equal(declined.body.payment.method, 'paypal');
    assert.equal(declined.body.payment.failureReason, 'account_declined');
    assert.equal(declined.body.orderStatus, 'pending');

    const order = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(order.body.order.status, 'pending');

    // The buyer switches the payment method on retry: card this time.
    const retry = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(retry.status, 201);
    assert.equal(retry.body.payment.status, 'succeeded');
    assert.equal(retry.body.payment.method, 'card');
    assert.equal(retry.body.orderStatus, 'paid');
  });

  await t.test('a PayPal account must be a valid email', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'paypal', paypalAccount: PAYPAL_INVALID },
    });
    assert.equal(res.status, 400);

    const missing = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'paypal' },
    });
    assert.equal(missing.status, 400);
  });

  await t.test('a cancelled order cannot be paid via PayPal either', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'changed my mind' },
    });

    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'paypal', paypalAccount: PAYPAL_OK },
    });
    assert.equal(res.status, 409);
  });

  await t.test('the recorded payment keeps its method', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'paypal', paypalAccount: PAYPAL_OK },
    });

    const view = await api(app.baseUrl, `/orders/${orderId}/payment`, { token: alice.token });
    assert.equal(view.status, 200);
    assert.equal(view.body.payments[0].method, 'paypal');
    assert.equal(view.body.payments[0].status, 'succeeded');
    assert.equal(view.body.orderStatus, 'paid');
  });
});
