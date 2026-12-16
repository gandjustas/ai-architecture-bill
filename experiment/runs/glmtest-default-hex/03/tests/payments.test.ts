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
    assert.equal(total, 750000);

    const res = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.payment.status, 'succeeded');
    assert.equal(res.body.payment.method, 'card');
    assert.equal(res.body.payment.amountMinorUnits, 750000);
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
    const placed = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token });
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
    assert.equal(paymentView.body.payment.status, 'failed');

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
    const placed = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token });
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
    await api(app.baseUrl, `/orders/${orderId}/cancel`, { method: 'POST', token: alice.token });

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
    assert.equal(view.body.payment.method, 'paypal');
    assert.equal(view.body.payment.status, 'succeeded');
    assert.equal(view.body.orderStatus, 'paid');
  });
});
