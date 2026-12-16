import { describe, expect, it } from 'vitest';
import {
  addToCart,
  cancel,
  capturePaypal,
  checkout,
  createAdmin,
  createProduct,
  getOrder,
  pay,
  paypalAccount,
  paypalDeclineAccount,
  registerUser,
  startPaypal,
  goodCard,
} from './helpers';

async function setupOrder() {
  const admin = await createAdmin();
  const customer = await registerUser();
  const product = await createProduct(admin.token, { price: 250000, stock: 5 });
  await addToCart(customer.token, product.id, 1);
  const order = await checkout(customer.token);
  return { admin, customer, product, order };
}

describe('POST /api/orders/:id/pay (method: paypal)', () => {
  it('creates an approval session without charging the buyer', async () => {
    const { customer, order } = await setupOrder();

    const res = await startPaypal(customer.token, order.id);

    expect(res.status).toBe(200);
    expect(res.body.payment.method).toBe('paypal');
    expect(res.body.payment.status).toBe('created');
    expect(typeof res.body.approvalToken).toBe('string');
    expect(res.body.approvalToken).toMatch(/^EC-/);
    expect(res.body.approvalUrl).toContain(res.body.approvalToken);
    // No money has moved yet: the order is still awaiting payment.
    expect(res.body.order.status).toBe('pending_payment');
    expect((await getOrder(customer.token, order.id)).body.status).toBe('pending_payment');
  });

  it('does not reserve the order against other payment methods', async () => {
    const { customer, order } = await setupOrder();
    await startPaypal(customer.token, order.id);

    // The buyer may change their mind and pay by card instead.
    const res = await pay(customer.token, order.id, goodCard);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
  });
});

describe('POST /api/orders/:id/paypal/capture', () => {
  it('completes the payment for an approved session', async () => {
    const { customer, order } = await setupOrder();
    const session = await startPaypal(customer.token, order.id);

    const res = await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.payment.method).toBe('paypal');
    expect(res.body.payment.status).toBe('succeeded');
    expect(res.body.payment.transactionId).toMatch(/^CAPTURE-/);
    expect(res.body.payment.accountEmail).toBe(paypalAccount.accountEmail);

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.status).toBe('paid');
  });

  it('rejects capture with an unknown token and keeps the order unpaid', async () => {
    const { customer, order } = await setupOrder();
    await startPaypal(customer.token, order.id);

    const res = await capturePaypal(customer.token, order.id, {
      approvalToken: 'EC-does-not-exist',
      ...paypalAccount,
    });

    expect(res.status).toBe(400);
    expect((await getOrder(customer.token, order.id)).body.status).toBe('pending_payment');
  });

  it('rejects capture with a token issued for another order', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 250000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const orderA = await checkout(customer.token);
    await addToCart(customer.token, product.id, 1);
    const orderB = await checkout(customer.token);

    const sessionB = await startPaypal(customer.token, orderB.id);
    const res = await capturePaypal(customer.token, orderA.id, {
      approvalToken: sessionB.body.approvalToken,
      ...paypalAccount,
    });

    expect(res.status).toBe(400);
    expect((await getOrder(customer.token, orderA.id)).body.status).toBe('pending_payment');
    expect((await getOrder(customer.token, orderB.id)).body.status).toBe('pending_payment');
  });

  it('declines an account without funds and allows starting a new session', async () => {
    const { customer, order } = await setupOrder();
    const session = await startPaypal(customer.token, order.id);

    const res = await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalDeclineAccount,
    });

    expect(res.status).toBe(402);
    expect(res.body.order.status).toBe('pending_payment');
    expect(res.body.payment.method).toBe('paypal');
    expect(res.body.payment.status).toBe('declined');
    expect(res.body.payment.failureReason).toBe('insufficient_funds');

    // The declined session cannot be reused.
    const reuse = await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });
    expect(reuse.status).toBe(409);

    // But the buyer can start a fresh session and pay with a funded account.
    const retry = await startPaypal(customer.token, order.id);
    expect(retry.body.approvalToken).not.toBe(session.body.approvalToken);
    const completed = await capturePaypal(customer.token, order.id, {
      approvalToken: retry.body.approvalToken,
      ...paypalAccount,
    });
    expect(completed.status).toBe(200);
    expect(completed.body.order.status).toBe('paid');

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.payments).toHaveLength(2); // declined attempt + succeeded capture
    expect(stored.body.payments.map((p: { status: string }) => p.status)).toEqual(['declined', 'succeeded']);
  });

  it('rejects capturing the same session twice', async () => {
    const { customer, order } = await setupOrder();
    const session = await startPaypal(customer.token, order.id);
    await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });

    const res = await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });

    expect(res.status).toBe(409);
  });

  it('rejects capture after the order was cancelled', async () => {
    const { customer, order } = await setupOrder();
    const session = await startPaypal(customer.token, order.id);
    const cancelled = await cancel(customer.token, order.id);
    expect(cancelled.status).toBe(200);

    const res = await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });

    expect(res.status).toBe(409);
    expect((await getOrder(customer.token, order.id)).body.status).toBe('cancelled');
  });

  it('rejects capture after the order was paid by card', async () => {
    const { customer, order } = await setupOrder();
    await startPaypal(customer.token, order.id);
    const cardPaid = await pay(customer.token, order.id, goodCard);
    expect(cardPaid.status).toBe(200);

    const res = await capturePaypal(customer.token, order.id, {
      approvalToken: cardPaid.body.approvalToken ?? 'EC-unused',
      ...paypalAccount,
    });

    expect(res.status).toBe(409);
    expect((await getOrder(customer.token, order.id)).body.status).toBe('paid');
  });

  it('only the owner can start and capture PayPal payments', async () => {
    const { customer, order } = await setupOrder();
    const stranger = await registerUser();
    const session = await startPaypal(customer.token, order.id);

    const strangerStart = await startPaypal(stranger.token, order.id);
    expect(strangerStart.status).toBe(404);

    const strangerCapture = await capturePaypal(stranger.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });
    expect(strangerCapture.status).toBe(404);
    expect((await getOrder(customer.token, order.id)).body.status).toBe('pending_payment');
  });

  it('validates the capture payload', async () => {
    const { customer, order } = await setupOrder();
    const session = await startPaypal(customer.token, order.id);

    const badBodies = [
      { approvalToken: session.body.approvalToken }, // missing accountEmail
      { accountEmail: paypalAccount.accountEmail }, // missing approvalToken
      { approvalToken: session.body.approvalToken, accountEmail: 'not-an-email' },
    ];

    for (const body of badBodies) {
      const res = await capturePaypal(customer.token, order.id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }

    // The session is still open after failed validation attempts.
    const ok = await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });
    expect(ok.status).toBe(200);
  });

  it('requires authentication', async () => {
    const res = await capturePaypal('no-token', 1, { approvalToken: 'EC-x', ...paypalAccount });
    expect(res.status).toBe(401);
  });
});
