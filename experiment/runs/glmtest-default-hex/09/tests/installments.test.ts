import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addToCart,
  api,
  CARD_DECLINED,
  CARD_OK,
  createProduct,
  loginAdmin,
  PAYPAL_OK,
  placeOrder,
  registerCustomer,
  startApp,
} from './helpers';

test('installments: paying an order in several parts', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  const admin = await loginAdmin(app.baseUrl);
  const alice = await registerCustomer(app.baseUrl);

  async function pay(
    token: string,
    orderId: string,
    body: object,
  ): Promise<{ status: number; body: any }> {
    return api(app.baseUrl, `/orders/${orderId}/payment`, { method: 'POST', token, body });
  }

  await t.test('an order can be paid in parts with different methods', async () => {
    const { orderId, total } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 300000,
      quantity: 2,
    });
    assert.equal(total, 540000); // 600000 - 10%

    // Part 1: card, explicit amount.
    const first = await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_OK,
      amountMinorUnits: 200000,
    });
    assert.equal(first.status, 201);
    assert.equal(first.body.payment.status, 'succeeded');
    assert.equal(first.body.payment.method, 'card');
    assert.equal(first.body.payment.amountMinorUnits, 200000);
    assert.equal(first.body.orderStatus, 'pending'); // not fully covered yet
    assert.equal(first.body.paidMinorUnits, 200000);
    assert.equal(first.body.remainingMinorUnits, 340000);

    // The order is still pending and visible as such.
    const orderView = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(orderView.body.order.status, 'pending');

    // Part 2: PayPal, explicit amount.
    const second = await pay(alice.token, orderId, {
      method: 'paypal',
      paypalAccount: PAYPAL_OK,
      amountMinorUnits: 340000,
    });
    assert.equal(second.status, 201);
    assert.equal(second.body.payment.method, 'paypal');
    assert.equal(second.body.orderStatus, 'paid');
    assert.equal(second.body.paidMinorUnits, 540000);
    assert.equal(second.body.remainingMinorUnits, 0);

    const paymentList = await api(app.baseUrl, `/orders/${orderId}/payment`, {
      token: alice.token,
    });
    assert.equal(paymentList.body.payments.length, 2);
    assert.deepEqual(
      paymentList.body.payments.map((p: any) => p.method),
      ['card', 'paypal'],
    );
    assert.equal(paymentList.body.paidMinorUnits, 540000);
    assert.equal(paymentList.body.totalMinorUnits, 540000);
  });

  await t.test('overpayment is forbidden', async () => {
    const { orderId, total } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 10000, // exactly 100 RUB
    });
    assert.equal(total, 10000);

    // An amount above the total cannot be charged even as the first payment.
    const tooMuch = await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_OK,
      amountMinorUnits: 15000,
    });
    assert.equal(tooMuch.status, 409);
    assert.match(tooMuch.body.error.message, /exceeds the remaining amount of 100\.00 RUB/);

    // A first part below the total is fine.
    const part = await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_OK,
      amountMinorUnits: 6000,
    });
    assert.equal(part.status, 201);
    assert.equal(part.body.orderStatus, 'pending');

    // The second part may not push the sum past the total.
    const overpay = await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_OK,
      amountMinorUnits: 5000, // 6000 + 5000 > 10000
    });
    assert.equal(overpay.status, 409);
    assert.match(overpay.body.error.message, /exceeds the remaining amount of 40\.00 RUB/);

    // The exact remainder completes the order.
    const rest = await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_OK,
      amountMinorUnits: 4000,
    });
    assert.equal(rest.status, 201);
    assert.equal(rest.body.orderStatus, 'paid');

    // A fully paid order accepts no more payments.
    const extra = await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_OK,
      amountMinorUnits: 100,
    });
    assert.equal(extra.status, 409);
    assert.equal(extra.body.error.code, 'conflict');
  });

  await t.test('a part amount must be a positive integer', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin);
    for (const amountMinorUnits of [0, -5000, 1.5, '10000']) {
      const res = await pay(alice.token, orderId, {
        method: 'card',
        cardNumber: CARD_OK,
        amountMinorUnits,
      });
      assert.equal(res.status, 400, `amount ${amountMinorUnits} must be rejected`);
    }
  });

  await t.test('omitting the amount pays off the remaining balance', async () => {
    const { orderId, total } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 180000,
    });
    const part = await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_OK,
      amountMinorUnits: 50000,
    });
    assert.equal(part.body.remainingMinorUnits, total - 50000);

    const rest = await pay(alice.token, orderId, {
      method: 'paypal',
      paypalAccount: PAYPAL_OK,
      // no amountMinorUnits: the rest is charged
    });
    assert.equal(rest.status, 201);
    assert.equal(rest.body.payment.amountMinorUnits, total - 50000);
    assert.equal(rest.body.orderStatus, 'paid');
  });

  await t.test('failed parts do not count towards the total', async () => {
    const { orderId, total } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 120000,
    });

    const declined = await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_DECLINED,
      amountMinorUnits: 60000,
    });
    assert.equal(declined.status, 201);
    assert.equal(declined.body.payment.status, 'failed');
    assert.equal(declined.body.orderStatus, 'pending');
    assert.equal(declined.body.paidMinorUnits, 0);
    assert.equal(declined.body.remainingMinorUnits, total);

    const good = await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_OK,
      amountMinorUnits: 60000,
    });
    assert.equal(good.body.paidMinorUnits, 60000);
    assert.equal(good.body.orderStatus, 'pending');

    const rest = await pay(alice.token, orderId, {
      method: 'paypal',
      paypalAccount: PAYPAL_OK,
    });
    assert.equal(rest.body.orderStatus, 'paid');
  });

  await t.test('parts have no own minimum; the order-level minimum still applies', async () => {
    // A 150 RUB order may be paid in three 50 RUB parts.
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin, {
      priceMinorUnits: 150000,
    });
    for (let i = 0; i < 3; i++) {
      const res = await pay(alice.token, orderId, {
        method: 'card',
        cardNumber: CARD_OK,
        amountMinorUnits: 50000,
      });
      assert.equal(res.status, 201);
    }
    const view = await api(app.baseUrl, `/orders/${orderId}`, { token: alice.token });
    assert.equal(view.body.order.status, 'paid');
  });

  await t.test('cancelling a partially paid order refunds every successful payment', async () => {
    const product = await createProduct(app.baseUrl, admin, { priceMinorUnits: 300000, stock: 5 });
    await addToCart(app.baseUrl, alice.token, product.id, 2);
    const placed = await api(app.baseUrl, '/orders', { method: 'POST', token: alice.token, body: { deliveryAddress: { region: 'msk', address: 'Tverskaya 1, apt. 2' } } });
    const orderId = placed.body.order.id;
    const total = placed.body.order.totalMinorUnits; // 540000 after the volume discount

    await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_OK,
      amountMinorUnits: 200000,
    });
    await pay(alice.token, orderId, {
      method: 'paypal',
      paypalAccount: PAYPAL_OK,
      amountMinorUnits: 340000, // covers the rest of the discounted total
    });
    // A failed attempt in between must not be refunded.
    await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_DECLINED,
      amountMinorUnits: 50000,
    });

    const cancel = await api(app.baseUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token: alice.token,
      body: { reason: 'split payment test' },
    });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.order.status, 'cancelled');

    const refunds = await api(app.baseUrl, `/orders/${orderId}/refund`, { token: alice.token });
    assert.equal(refunds.status, 200);
    assert.equal(refunds.body.refunds.length, 2);
    assert.deepEqual(
      refunds.body.refunds.map((r: any) => [r.method, r.amountMinorUnits, r.status]),
      [
        ['card', 200000, 'succeeded'],
        ['paypal', 340000, 'succeeded'],
      ],
    );
    assert.ok(refunds.body.refunds.every((r: any) => r.reason === 'split payment test'));
    assert.equal(refunds.body.refundedMinorUnits, 540000);

    // Stock went back to the warehouse.
    assert.equal((await api(app.baseUrl, `/products/${product.id}`)).body.product.stock, 5);
  });

  await t.test('a delivered order cannot be paid, even a part of it', async () => {
    const { orderId } = await placeOrder(app.baseUrl, alice.token, admin, { priceMinorUnits: 90000 });
    await pay(alice.token, orderId, { method: 'card', cardNumber: CARD_OK });
    await api(app.baseUrl, `/orders/${orderId}/deliver`, { method: 'POST', token: admin });

    const res = await pay(alice.token, orderId, {
      method: 'card',
      cardNumber: CARD_OK,
      amountMinorUnits: 1000,
    });
    assert.equal(res.status, 409);
    assert.match(res.body.error.message, /cannot be paid/);
  });
});
