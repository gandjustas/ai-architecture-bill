import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, PAYPAL_DECLINED_PAYER, setupTestApp, VALID_CARD, ADDRESS } from './helpers';

let t: Awaited<ReturnType<typeof setupTestApp>>;

beforeAll(async () => {
  t = await setupTestApp();
});
afterAll(async () => {
  await t.db.close();
});
beforeEach(async () => {
  await t.reset();
});

async function placeOrder(token: string, priceKopecks = 15990, quantity = 2) {
  const p = await t.product('Item', priceKopecks, 10);
  await t.http().post('/cart/items').set(bearer(token)).send({ productId: p.id, quantity }).expect(201);
  const res = await t.http().post('/orders').set(bearer(token)).send({ deliveryAddress: ADDRESS }).expect(201);
  return { order: res.body, product: p };
}

const orderStatus = async (token: string, id: string) =>
  (await t.http().get(`/orders/${id}`).set(bearer(token)).expect(200)).body.status;

describe('payment method selection', () => {
  it('card is used when method is "card" explicitly', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    const res = await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send({ method: 'card', ...VALID_CARD }).expect(201);
    expect(res.body).toMatchObject({ method: 'card', status: 'succeeded', cardLast4: '4242' });
  });

  it('rejects unknown payment methods', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send({ method: 'bitcoin' }).expect(400);
    expect(await orderStatus(c.token, order.id)).toBe('pending_payment');
  });
});

describe('PayPal', () => {
  it('starts a pending PayPal payment with an approval link, then captures it', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);

    const start = await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send({ method: 'paypal' }).expect(202);
    expect(start.body).toMatchObject({ method: 'paypal', status: 'pending', amountKopecks: 31980, cardLast4: null });
    expect(start.body.approvalUrl).toMatch(/^https:\/\/.*paypal.*token=/);
    expect(await orderStatus(c.token, order.id)).toBe('pending_payment');

    const capture = await t.http().post(`/payments/${start.body.id}/capture`).set(bearer(c.token)).expect(201);
    expect(capture.body).toMatchObject({ method: 'paypal', status: 'succeeded', approvalUrl: null });
    expect(capture.body.transactionId).toMatch(/^CAP-/);
    expect(await orderStatus(c.token, order.id)).toBe('paid');

    await t.http().post(`/payments/${start.body.id}/capture`).set(bearer(c.token)).expect(409);
    // a paid order can still be cancelled: the money goes back via PayPal
    const cancel = await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(cancel.body.refund).toMatchObject({ method: 'paypal', amountKopecks: 31980 });
  });

  it('declined PayPal capture leaves the order unpaid; buyer may then pay by card', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    const start = await t.http()
      .post(`/orders/${order.id}/pay`)
      .set(bearer(c.token))
      .send({ method: 'paypal', payerEmail: PAYPAL_DECLINED_PAYER })
      .expect(202);
    const capture = await t.http().post(`/payments/${start.body.id}/capture`).set(bearer(c.token)).expect(402);
    expect(capture.body).toMatchObject({ status: 'declined', failureReason: expect.stringContaining('INSTRUMENT_DECLINED') });
    expect(await orderStatus(c.token, order.id)).toBe('pending_payment');

    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    expect(await orderStatus(c.token, order.id)).toBe('paid');
  });

  it('cannot capture after the order was cancelled; stock is returned on cancel', async () => {
    const c = await t.customer();
    const { order, product } = await placeOrder(c.token);
    const start = await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send({ method: 'paypal' }).expect(202);
    await t.http().post(`/orders/${order.id}/cancel`).set(bearer(c.token)).send({ reason: 'changed my mind' }).expect(200);
    expect(await t.stockOf(product.id)).toBe(10);
    await t.http().post(`/payments/${start.body.id}/capture`).set(bearer(c.token)).expect(409);
    expect(await orderStatus(c.token, order.id)).toBe('cancelled');
  });

  it('cannot capture after the order was paid by card', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    const start = await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send({ method: 'paypal' }).expect(202);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send(VALID_CARD).expect(201);
    await t.http().post(`/payments/${start.body.id}/capture`).set(bearer(c.token)).expect(409);
  });

  it("another customer cannot capture someone else's PayPal payment", async () => {
    const c1 = await t.customer();
    const c2 = await t.customer();
    const { order } = await placeOrder(c1.token);
    const start = await t.http().post(`/orders/${order.id}/pay`).set(bearer(c1.token)).send({ method: 'paypal' }).expect(202);
    await t.http().post(`/payments/${start.body.id}/capture`).set(bearer(c2.token)).expect(404);
    await t.http().post('/payments/00000000-0000-0000-0000-000000000000/capture').set(bearer(c1.token)).expect(404);
    expect(await orderStatus(c1.token, order.id)).toBe('pending_payment');
  });

  it('validates payer email', async () => {
    const c = await t.customer();
    const { order } = await placeOrder(c.token);
    await t.http().post(`/orders/${order.id}/pay`).set(bearer(c.token)).send({ method: 'paypal', payerEmail: 'nope' }).expect(400);
  });
});
