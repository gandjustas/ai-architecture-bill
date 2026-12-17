import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  createProductAsAdmin,
  getPaymentRows,
  getRefundRows,
  getStock,
  registerAndLogin,
  setupTestEnv,
  teardownTestEnv,
  TestEnv,
  uniqueEmail,
} from './helpers';

const APPROVED_CARD = '4111111111111111';
const DECLINED_CARD = '5111111111111111';

/**
 * Partial payments: an order can be paid in several parts, possibly with
 * different methods. It becomes paid once successful payments cover the
 * total; overpayment is forbidden; cancelling refunds every successful
 * payment.
 */
describe('partial payments', () => {
  let env: TestEnv;
  let adminToken: string;
  let buyerToken: string;
  let buyerId: string;

  beforeAll(async () => {
    env = await setupTestEnv();
    adminToken = (await registerAndLogin(env, uniqueEmail('admin'), 'admin')).token;
    const buyer = await registerAndLogin(env, uniqueEmail('buyer'));
    buyerToken = buyer.token;
    buyerId = buyer.id;
  });

  afterAll(async () => {
    await teardownTestEnv(env);
  });

  async function newOrder(name: string, priceCents: number, quantity = 1) {
    const product = await createProductAsAdmin(env, adminToken, {
      name,
      priceCents,
      stock: 20,
    });
    await env
      .api()
      .post('/api/cart/items')
      .set(auth(buyerToken))
      .send({ productId: product.id, quantity });
    const order = (await env.api().post('/api/orders').set(auth(buyerToken))).body;
    return { product, order };
  }

  function pay(orderId: string, body: Record<string, unknown>) {
    return env
      .api()
      .post(`/api/orders/${orderId}/pay`)
      .set(auth(buyerToken))
      .send(body);
  }

  it('pays an order in several parts with different methods', async () => {
    const { order } = await newOrder('Split payment item', 30000);

    const part1 = await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 10000 });
    expect(part1.status).toBe(200);
    expect(part1.body.status).toBe('pending'); // not fully paid yet

    const part2 = await pay(order.id, { method: 'paypal', payerEmail: 'buyer@example.com', amountCents: 12000 });
    expect(part2.status).toBe(200);
    expect(part2.body.status).toBe('pending');

    const part3 = await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 8000 });
    expect(part3.status).toBe(200);
    expect(part3.body.status).toBe('paid'); // total covered -> paid

    const payments = await getPaymentRows(env, order.id);
    expect(payments).toHaveLength(3);
    expect(payments.every((p) => p.status === 'approved')).toBe(true);
    expect(payments.reduce((sum, p) => sum + p.amount_cents, 0)).toBe(30000);
    expect(payments.map((p) => p.method)).toEqual(['card', 'paypal', 'card']);
  });

  it('forbids overpayment', async () => {
    const { order } = await newOrder('Overpay item', 20000);

    await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 15000 });

    const tooMuch = await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 5001 });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toContain('exceeds');

    const exact = await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 5000 });
    expect(exact.status).toBe(200);
    expect(exact.body.status).toBe('paid');

    // A paid order accepts no further payments.
    const afterPaid = await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 1 });
    expect(afterPaid.status).toBe(409);
  });

  it('rejects non-positive or fractional payment amounts', async () => {
    const { order } = await newOrder('Bad amount item', 20000);

    const zero = await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 0 });
    expect(zero.status).toBe(400);

    const negative = await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: -100 });
    expect(negative.status).toBe(400);

    const fractional = await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 10.5 });
    expect(fractional.status).toBe(400);
  });

  it('does not count a declined part towards the paid sum', async () => {
    const { order } = await newOrder('Declined part item', 20000);

    await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 5000 });

    const declined = await pay(order.id, { method: 'card', cardNumber: DECLINED_CARD, amountCents: 15000 });
    expect(declined.status).toBe(402);

    const fetched = await env.api().get(`/api/orders/${order.id}`).set(auth(buyerToken));
    expect(fetched.body.status).toBe('pending');

    // The declined part leaves the remaining amount untouched.
    const rest = await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 15000 });
    expect(rest.status).toBe(200);
    expect(rest.body.status).toBe('paid');

    const payments = await getPaymentRows(env, order.id);
    expect(payments.filter((p) => p.status === 'approved').reduce((s, p) => s + p.amount_cents, 0)).toBe(20000);
  });

  it('cancelling an order refunds all successful payments', async () => {
    const { product, order } = await newOrder('Refund all item', 20000);
    expect(await getStock(env, product.id)).toBe(19);

    await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 10000 });
    await pay(order.id, { method: 'paypal', payerEmail: 'buyer@example.com', amountCents: 10000 });

    const cancel = await env
      .api()
      .post(`/api/orders/${order.id}/cancel`)
      .set(auth(buyerToken))
      .send({ reason: 'refund all check' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('cancelled');

    // Every successful payment was refunded through its own provider.
    const refunds = await getRefundRows(env, order.id);
    expect(refunds).toHaveLength(2);
    expect(refunds.map((r) => r.method).sort()).toEqual(['card', 'paypal']);
    expect(refunds.reduce((sum, r) => sum + r.amount_cents, 0)).toBe(20000);
    expect(refunds.every((r) => r.reason === 'refund all check')).toBe(true);

    // Stock is returned as well.
    expect(await getStock(env, product.id)).toBe(20);

    const notification = env.container.notifications.notificationsFor(buyerId).find(
      (n) => n.orderId === order.id,
    );
    expect(notification!.refunded).toBe(true);
  });

  it('pays the remaining balance when amountCents is omitted', async () => {
    const { order } = await newOrder('Remainder item', 20000);

    await pay(order.id, { method: 'card', cardNumber: APPROVED_CARD, amountCents: 5000 });
    const rest = await pay(order.id, { method: 'paypal', payerEmail: 'buyer@example.com' });
    expect(rest.status).toBe(200);
    expect(rest.body.status).toBe('paid');

    const payments = await getPaymentRows(env, order.id);
    expect(payments.map((p) => p.amount_cents)).toEqual([5000, 15000]);
  });
});