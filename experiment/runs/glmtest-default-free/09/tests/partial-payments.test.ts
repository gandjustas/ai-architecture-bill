import { describe, expect, it } from 'vitest';
import {
  addToCart,
  cancel,
  capturePaypal,
  checkout,
  createAdmin,
  createProduct,
  getOrder,
  getNotifications,
  getProduct,
  goodCard,
  pay,
  paypalAccount,
  refundRestrictedCard,
  registerUser,
  startPaypal,
} from './helpers';

async function setupOrder(price = 500000) {
  const admin = await createAdmin();
  const customer = await registerUser();
  const product = await createProduct(admin.token, { name: 'TV', price, stock: 10 });
  await addToCart(customer.token, product.id, 1);
  const order = await checkout(customer.token);
  return { admin, customer, product, order };
}

describe('paying an order in parts', () => {
  it('accepts several card payments until they cover the total', async () => {
    const { customer, order } = await setupOrder(); // total 500000

    const first = await pay(customer.token, order.id, { ...goodCard, amount: 200000 });
    expect(first.status).toBe(200);
    expect(first.body.order.status).toBe('pending_payment'); // not fully paid yet
    expect(first.body.order.paidAmount).toBe(200000);
    expect(first.body.payment.amount).toBe(200000);

    const second = await pay(customer.token, order.id, { ...goodCard, amount: 100000 });
    expect(second.status).toBe(200);
    expect(second.body.order.paidAmount).toBe(300000);
    expect(second.body.order.status).toBe('pending_payment');

    const rest = await pay(customer.token, order.id, goodCard); // no amount -> remaining
    expect(rest.status).toBe(200);
    expect(rest.body.payment.amount).toBe(200000); // 500000 - 300000
    expect(rest.body.order.status).toBe('paid');
    expect(rest.body.order.paidAmount).toBe(500000);

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.payments).toHaveLength(3);
    expect(stored.body.payments.every((p: { status: string }) => p.status === 'succeeded')).toBe(true);
  });

  it('mixes payment methods across installments', async () => {
    const { customer, order } = await setupOrder();

    const cardPart = await pay(customer.token, order.id, { ...goodCard, amount: 200000 });
    expect(cardPart.status).toBe(200);
    expect(cardPart.body.order.status).toBe('pending_payment');

    const session = await startPaypal(customer.token, order.id); // remaining by default
    expect(session.status).toBe(200);
    expect(session.body.payment.amount).toBe(300000);
    expect(session.body.order.status).toBe('pending_payment');

    const captured = await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });
    expect(captured.status).toBe(200);
    expect(captured.body.order.status).toBe('paid');
    expect(captured.body.order.paidAmount).toBe(500000);

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.payments.map((p: { method: string }) => p.method)).toEqual(['card', 'paypal']);
  });

  it('rejects a card payment that would overpay the order', async () => {
    const { customer, order } = await setupOrder();

    const first = await pay(customer.token, order.id, { ...goodCard, amount: 300000 });
    expect(first.status).toBe(200);

    const overpay = await pay(customer.token, order.id, { ...goodCard, amount: 300000 });
    expect(overpay.status).toBe(409);
    expect(overpay.body.error).toMatch(/exceeds the remaining/i);
    expect(overpay.body.remaining).toBe(200000);

    // The rejected attempt left no payment record and nothing changed.
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.payments).toHaveLength(1);
    expect(stored.body.paidAmount).toBe(300000);
    expect(stored.body.status).toBe('pending_payment');
  });

  it('rejects a paypal session for more than the remaining amount', async () => {
    const { customer, order } = await setupOrder();

    await pay(customer.token, order.id, { ...goodCard, amount: 300000 }); // remaining 200000

    const res = await pay(customer.token, order.id, { method: 'paypal', amount: 300000 });
    expect(res.status).toBe(409);
    expect((await getOrder(customer.token, order.id)).body.payments).toHaveLength(1);
  });

  it('a capture cannot push the paid amount above the total', async () => {
    const { customer, order } = await setupOrder(); // total 500000

    // Two sessions, each for 400000: each fits into the remaining 500000 at
    // creation time, but they cannot both be captured.
    const first = await pay(customer.token, order.id, { method: 'paypal', amount: 400000 });
    const second = await pay(customer.token, order.id, { method: 'paypal', amount: 400000 });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    const capturedFirst = await capturePaypal(customer.token, order.id, {
      approvalToken: first.body.approvalToken,
      ...paypalAccount,
    });
    expect(capturedFirst.status).toBe(200);
    expect(capturedFirst.body.order.status).toBe('pending_payment'); // 400000 of 500000
    expect(capturedFirst.body.order.paidAmount).toBe(400000);

    const capturedSecond = await capturePaypal(customer.token, order.id, {
      approvalToken: second.body.approvalToken,
      ...paypalAccount,
    });
    expect(capturedSecond.status).toBe(409);
    expect(capturedSecond.body.error).toMatch(/exceed the remaining/i);
    expect(capturedSecond.body.remaining).toBe(100000);

    // The second session stays open but can never be captured now.
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.status).toBe('pending_payment');
    expect(stored.body.paidAmount).toBe(400000);
    expect(stored.body.payments.find((p: { id: number }) => p.id === second.body.payment.id)?.status).toBe('created');
  });

  it('a declined installment does not consume the remaining amount', async () => {
    const { customer, order } = await setupOrder();
    const declinedCard = { ...goodCard, cardNumber: '4000000000000000' };

    const declined = await pay(customer.token, order.id, { ...declinedCard, amount: 200000 });
    expect(declined.status).toBe(402);
    expect(declined.body.order.paidAmount).toBe(0);

    const retry = await pay(customer.token, order.id, { ...goodCard, amount: 200000 });
    expect(retry.status).toBe(200);
    expect(retry.body.order.paidAmount).toBe(200000);
  });

  it('rejects non-positive and non-integer amounts', async () => {
    const { customer, order } = await setupOrder();

    for (const amount of [0, -100, 1.5, 'many']) {
      const res = await pay(customer.token, order.id, { ...goodCard, amount });
      expect(res.status, JSON.stringify({ amount })).toBe(400);
    }
  });
});

describe('cancelling an order with several payments refunds all of them', () => {
  it('refunds every successful payment through its own provider', async () => {
    const { customer, product, order } = await setupOrder();

    await pay(customer.token, order.id, { ...goodCard, amount: 200000 });
    const session = await startPaypal(customer.token, order.id);
    await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });

    const res = await cancel(customer.token, order.id, 'Split payment, full refund please');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.refunds).toHaveLength(2);
    expect(res.body.refunds[0]).toMatchObject({ provider: 'card', amount: 200000, status: 'succeeded' });
    expect(res.body.refunds[1]).toMatchObject({ provider: 'paypal', amount: 300000, status: 'succeeded' });
    expect((await getProduct(product.id)).stock).toBe(10);

    const notifications = await getNotifications(customer.token);
    const notification = notifications.body.find(
      (n: { payload: { orderId: number } }) => n.payload.orderId === order.id,
    );
    expect(notification.payload.reason).toBe('Split payment, full refund please');
    expect(notification.payload.refunds).toHaveLength(2);
    expect(notification.payload.refunds[0].provider).toBe('card');
    expect(notification.payload.refunds[1].provider).toBe('paypal');
  });

  it('when one refund declines the order stays paid; a retry skips refunded payments', async () => {
    const { admin, customer, product, order } = await setupOrder();

    // Payment A comes from a refund-restricted card, payment B from a normal one.
    await pay(customer.token, order.id, { ...refundRestrictedCard, amount: 100000 });
    await pay(customer.token, order.id, { ...goodCard, amount: 400000 });

    const firstAttempt = await cancel(admin.token, order.id, 'Cancel it all');
    expect(firstAttempt.status).toBe(402);
    expect(firstAttempt.body.order.status).toBe('paid');
    // Payment B was refunded, payment A declined.
    expect(firstAttempt.body.refunds).toHaveLength(1);
    expect(firstAttempt.body.refunds[0]).toMatchObject({ provider: 'card', status: 'declined', amount: 100000 });

    // Stock is not returned while the money is not fully back.
    expect((await getProduct(product.id)).stock).toBe(9);

    const retry = await cancel(admin.token, order.id, 'Trying again');
    expect(retry.status).toBe(402); // payment A can never be refunded
    // Payment B was NOT refunded twice: A got one more declined attempt.
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.refunds).toHaveLength(3); // A declined, B succeeded, A declined again
    const bRefunds = stored.body.refunds.filter((r: { paymentId: number; status: string }) => {
      // payment B is the succeeded 400000 payment
      return r.amount === 400000;
    });
    expect(bRefunds).toHaveLength(1);
    expect(bRefunds[0].status).toBe('succeeded');
  });
});
