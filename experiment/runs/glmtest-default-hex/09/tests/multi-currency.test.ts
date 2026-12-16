import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addToCart,
  api,
  CARD_OK,
  createProduct,
  loginAdmin,
  PAYPAL_OK,
  placeOrder,
  registerCustomer,
  startApp,
} from './helpers';

test('multi-currency: orders are single-currency, money moves in the order currency', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl);

  await t.test('a cart may mix currencies, but checkout rejects it', async () => {
    const rub = await createProduct(app.baseUrl, admin, { priceMinorUnits: 100000, currency: 'RUB', stock: 5 });
    const usd = await createProduct(app.baseUrl, admin, { priceMinorUnits: 2000, currency: 'USD', stock: 5 });
    await addToCart(app.baseUrl, alice.token, rub.id, 1);
    await addToCart(app.baseUrl, alice.token, usd.id, 1);

    const ordersBefore = await api(app.baseUrl, '/orders', { token: alice.token });
    const before = ordersBefore.body.orders.length;

    const res = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /same currency/);

    // Atomic: no stock taken, no order created, cart intact.
    assert.equal((await api(app.baseUrl, `/products/${rub.id}`)).body.product.stock, 5);
    assert.equal((await api(app.baseUrl, `/products/${usd.id}`)).body.product.stock, 5);
    const ordersAfter = await api(app.baseUrl, '/orders', { token: alice.token });
    assert.equal(ordersAfter.body.orders.length, before);
    const cart = await api(app.baseUrl, '/cart', { token: alice.token });
    assert.equal(cart.body.cart.items.length, 2);
  });

  await t.test('removing one currency from the cart makes checkout possible', async () => {
    const cart = await api(app.baseUrl, '/cart', { token: alice.token });
    const rubLine = cart.body.cart.items.find((i: any) => i.currency === 'RUB');
    await api(app.baseUrl, `/cart/items/${rubLine.productId}`, {
      method: 'DELETE',
      token: alice.token,
    });

    const res = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    assert.equal(res.status, 201);
    assert.equal(res.body.order.currency, 'USD');
    assert.equal(res.body.order.totalMinorUnits, 2000);
  });

  await t.test('a single-currency order is paid and refunded in its own currency', async () => {
    // EUR order paid with PayPal, then cancelled: both payment and refund in EUR.
    const { orderId, total, currency } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 4999,
      currency: 'EUR',
      quantity: 2,
    });
    assert.equal(currency, 'EUR');
    assert.equal(total, 9998);

    const pay = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'paypal', paypalAccount: PAYPAL_OK },
    });
    assert.equal(pay.status, 201);
    assert.equal(pay.body.payment.currency, 'EUR');
    assert.equal(pay.body.payment.amountMinorUnits, 9998);

    const cancel = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'wrong currency' },
    });
    assert.equal(cancel.status, 200);

    const refund = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: alice.token });
    assert.equal(refund.status, 200);
    assert.equal(refund.body.refunds[0].currency, 'EUR');
    assert.equal(refund.body.refunds[0].amountMinorUnits, 9998);
    assert.equal(refund.body.refunds[0].method, 'paypal');
  });

  await t.test('a USD order paid with a card keeps USD in payment and refund', async () => {
    const { orderId, total, currency } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 1250,
      currency: 'USD',
      quantity: 4,
    });
    assert.equal(currency, 'USD');
    assert.equal(total, 5000);

    const pay = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      method: 'POST',
      token: alice.token,
      body: { method: 'card', cardNumber: CARD_OK },
    });
    assert.equal(pay.status, 201);
    assert.equal(pay.body.payment.currency, 'USD');
    assert.equal(pay.body.payment.amountMinorUnits, 5000);
    assert.equal(pay.body.orderStatus, 'paid');

    const cancel = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'too weak for the price' },
    });
    assert.equal(cancel.status, 200);

    const refund = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: alice.token });
    assert.equal(refund.body.refunds[0].currency, 'USD');
    assert.equal(refund.body.refunds[0].amountMinorUnits, 5000);
    assert.equal(refund.body.refunds[0].method, 'card');
  });

  await t.test('currency change after add-to-cart surfaces at checkout', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 5000, currency: 'RUB', stock: 10 });
    const other = await createProduct(app.baseUrl, admin, { priceMinorUnits: 7000, currency: 'RUB', stock: 10 });
    await addToCart(app.baseUrl, alice.token, product.id, 1);
    await addToCart(app.baseUrl, alice.token, other.id, 1);

    // Admin re-prices one product into USD after it was added to the cart.
    await api(app.baseUrl, `/products/${product.id}`, {
      method: 'PATCH',
      token: admin,
      body: { currency: 'USD' },
    });

    const res = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /same currency/);
  });
});
