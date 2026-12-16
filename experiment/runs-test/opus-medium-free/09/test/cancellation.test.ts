import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StubPaymentGateway } from '../src/payment';
import { StubPayPalClient } from '../src/paypal';
import {
  bearer,
  createProduct,
  loginAdmin,
  loginAs,
  PUBLIC_BASE_URL,
  registerCustomer,
  setupTestApp,
  stockOf,
  VALID_CARD, ADDRESS } from './helpers';

const cardGateway = new StubPaymentGateway();
const paypal = new StubPayPalClient(PUBLIC_BASE_URL);
const ctx = setupTestApp({ paymentGateway: cardGateway, paypalClient: paypal });

afterEach(() => {
  vi.restoreAllMocks();
});

/** A 2 × 100 ₽ order, optionally paid by card or PayPal. */
async function makeOrder(pay: 'none' | 'card' | 'paypal' = 'none') {
  const admin = await loginAdmin(ctx);
  const product = await createProduct(ctx, admin.token, { priceKopecks: 10000, stock: 10 });
  const buyer = await registerCustomer(ctx);
  await request(ctx.app).post('/cart/items').set(bearer(buyer.token)).send({ productId: product.id, quantity: 2 });
  const order = (await request(ctx.app).post('/orders').set(bearer(buyer.token)).send({ shippingAddress: ADDRESS })).body.order as { id: number };
  if (pay === 'card') {
    expect((await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send(VALID_CARD)).status).toBe(200);
  } else if (pay === 'paypal') {
    const { paypalOrderId, approveUrl } = (
      await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send({ method: 'paypal' })
    ).body.payment;
    await request(ctx.app).get(approveUrl.replace(PUBLIC_BASE_URL, ''));
    const cap = await request(ctx.app)
      .post(`/orders/${order.id}/pay/paypal/capture`)
      .set(bearer(buyer.token))
      .send({ paypalOrderId });
    expect(cap.status).toBe(200);
  }
  return { admin, buyer, product, order };
}

const startAssembly = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/start-assembly`).set(bearer(token));
const cancel = (orderId: number, token: string, body: object = { reason: 'Нашёл дешевле' }) =>
  request(ctx.app).post(`/orders/${orderId}/cancel`).set(bearer(token)).send(body);

describe('assembly stage', () => {
  it('admin starts assembly of a paid or unpaid order; the flag is visible on the order', async () => {
    const paid = await makeOrder('card');
    const res = await startAssembly(paid.order.id, paid.admin.token);
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: 'paid', assemblyStarted: true });
    expect(res.body.order.assemblyStartedAt).not.toBeNull();

    const unpaid = await makeOrder('none');
    const res2 = await startAssembly(unpaid.order.id, unpaid.admin.token);
    expect(res2.body.order).toMatchObject({ status: 'pending', assemblyStarted: true });

    const mine = await request(ctx.app).get(`/orders/${unpaid.order.id}`).set(bearer(unpaid.buyer.token));
    expect(mine.body.order.assemblyStarted).toBe(true);
  });

  it('new orders are not in assembly', async () => {
    const { buyer, order } = await makeOrder();
    const res = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(buyer.token));
    expect(res.body.order).toMatchObject({ assemblyStarted: false, assemblyStartedAt: null });
  });

  it('cannot start twice, nor for cancelled or delivered orders', async () => {
    const a = await makeOrder('card');
    expect((await startAssembly(a.order.id, a.admin.token)).status).toBe(200);
    const again = await startAssembly(a.order.id, a.admin.token);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('assembly_already_started');

    const b = await makeOrder('none');
    await cancel(b.order.id, b.buyer.token);
    expect((await startAssembly(b.order.id, b.admin.token)).status).toBe(409);

    const c = await makeOrder('card');
    await request(ctx.app).post(`/orders/${c.order.id}/deliver`).set(bearer(c.admin.token));
    expect((await startAssembly(c.order.id, c.admin.token)).status).toBe(409);
    expect((await startAssembly(999999, c.admin.token)).status).toBe(404);
  });

  it('only staff with the assemble permission can start assembly', async () => {
    const { buyer, order } = await makeOrder('card');
    const manager = await loginAs(ctx, 'manager');
    const support = await loginAs(ctx, 'support');
    for (const token of [buyer.token, manager.token, support.token]) {
      expect((await startAssembly(order.id, token)).status).toBe(403);
    }
  });

  it('delivering an order marks it as assembled', async () => {
    const { admin, order } = await makeOrder('card');
    const res = await request(ctx.app).post(`/orders/${order.id}/deliver`).set(bearer(admin.token));
    expect(res.body.order).toMatchObject({ status: 'delivered', assemblyStarted: true });
  });
});

describe('cancellation rules', () => {
  it('a paid order can be cancelled (with refund) before assembly starts', async () => {
    const { buyer, product, order } = await makeOrder('card');
    const res = await cancel(order.id, buyer.token);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('cancelled');
    expect(res.body.refunds).toMatchObject([{ method: 'card', amountKopecks: 20000 }]);
    expect(await stockOf(ctx, product.id)).toBe(10);
  });

  it.each(['card', 'paypal'] as const)(
    'a %s-paid order cannot be cancelled after assembly started: no refund, stock untouched',
    async (method) => {
      const { admin, buyer, product, order } = await makeOrder(method);
      await startAssembly(order.id, admin.token);
      const cardSpy = vi.spyOn(cardGateway, 'refund');
      const paypalSpy = vi.spyOn(paypal, 'refundCapture');

      for (const token of [buyer.token, admin.token]) {
        const res = await cancel(order.id, token);
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('assembly_started');
      }
      expect(cardSpy).not.toHaveBeenCalled();
      expect(paypalSpy).not.toHaveBeenCalled();
      expect(await stockOf(ctx, product.id)).toBe(8);
      const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(buyer.token));
      expect(after.body.order).toMatchObject({ status: 'paid', refundedAt: null, cancelReason: null });
      expect(ctx.notifier.sent).toHaveLength(0);
    },
  );

  it('an unpaid order cannot be cancelled after assembly started', async () => {
    const { admin, buyer, product, order } = await makeOrder('none');
    await startAssembly(order.id, admin.token);
    const res = await cancel(order.id, buyer.token);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('assembly_started');
    expect((await cancel(order.id, admin.token)).status).toBe(409);
    expect(await stockOf(ctx, product.id)).toBe(8);
  });

  it('an unpaid order can still be cancelled before assembly', async () => {
    const { buyer, product, order } = await makeOrder('none');
    const res = await cancel(order.id, buyer.token);
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([]);
    expect(await stockOf(ctx, product.id)).toBe(10);
  });

  it('assembly started on an unpaid order does not block paying it', async () => {
    const { admin, buyer, order } = await makeOrder('none');
    await startAssembly(order.id, admin.token);
    const pay = await request(ctx.app).post(`/orders/${order.id}/pay`).set(bearer(buyer.token)).send(VALID_CARD);
    expect(pay.status).toBe(200);
    expect(pay.body.order).toMatchObject({ status: 'paid', assemblyStarted: true });
  });

  it('cancel racing with start of assembly: exactly one wins', async () => {
    const { admin, buyer, product, order } = await makeOrder('card');
    const [c, a] = await Promise.all([cancel(order.id, buyer.token), startAssembly(order.id, admin.token)]);
    expect([c.status, a.status].sort()).toEqual([200, 409]);
    const final = (await request(ctx.app).get(`/orders/${order.id}`).set(bearer(admin.token))).body.order;
    if (c.status === 200) {
      expect(final).toMatchObject({ status: 'cancelled', assemblyStarted: false });
      expect(await stockOf(ctx, product.id)).toBe(10);
    } else {
      expect(final).toMatchObject({ status: 'paid', assemblyStarted: true });
      expect(await stockOf(ctx, product.id)).toBe(8);
    }
  });
});

describe('cancellation reason', () => {
  it('is required', async () => {
    const { buyer, order } = await makeOrder('card');
    expect((await cancel(order.id, buyer.token, {})).status).toBe(400);
    expect((await cancel(order.id, buyer.token, { reason: '  ' })).status).toBe(400);
    expect((await cancel(order.id, buyer.token, { reason: 42 })).status).toBe(400);
    expect((await cancel(order.id, buyer.token, { reason: 'x'.repeat(501) })).status).toBe(400);
    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(buyer.token));
    expect(after.body.order.status).toBe('paid');
  });

  it('card: reason is stored on the order and refund, passed to the gateway and sent to the buyer', async () => {
    const { admin, buyer, order } = await makeOrder('card');
    const spy = vi.spyOn(cardGateway, 'refund');
    const reason = 'Товар закончился на складе поставщика';

    const res = await cancel(order.id, admin.token, { reason });
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ cancelReason: reason, cancelledBy: admin.id });
    expect(res.body.refunds).toMatchObject([{ reason }]);
    expect(spy.mock.calls[0][0].reason).toBe(reason);

    const { rows } = await ctx.pool.query('SELECT reason FROM refunds WHERE order_id = $1', [order.id]);
    expect(rows).toEqual([{ reason }]);

    expect(ctx.notifier.sent).toHaveLength(1);
    const n = ctx.notifier.sent[0];
    expect(n.userId).toBe(buyer.id);
    expect(n.body).toContain(`Причина: ${reason}`);
    expect(n.data).toMatchObject({ reason, refunds: [{ reason }] });

    const support = await loginAs(ctx, 'support');
    const payments = await request(ctx.app).get(`/orders/${order.id}/payments`).set(bearer(support.token));
    expect(payments.body.payments[0].refunds[0].reason).toBe(reason);
  });

  it('PayPal: reason goes into the refund note to the payer', async () => {
    const { buyer, order } = await makeOrder('paypal');
    const spy = vi.spyOn(paypal, 'refundCapture');
    const res = await cancel(order.id, buyer.token, { reason: 'Передумал' });
    expect(res.status).toBe(200);
    expect(spy.mock.calls[0][1].note_to_payer).toBe('Order cancelled: Передумал');
    expect(res.body.refunds).toMatchObject([{ method: 'paypal', reason: 'Передумал' }]);
  });

  it('unpaid orders: reason is in the notification, no refund', async () => {
    const { buyer, order } = await makeOrder('none');
    const res = await cancel(order.id, buyer.token, { reason: 'Ошибся адресом' });
    expect(res.body.order.cancelReason).toBe('Ошибся адресом');
    expect(ctx.notifier.sent[0].body).toContain('Причина: Ошибся адресом');
    expect(ctx.notifier.sent[0].data).toMatchObject({ reason: 'Ошибся адресом', refunds: [] });
  });

  it('a failed refund records the reason but leaves the order paid', async () => {
    const { buyer, order } = await makeOrder('card');
    vi.spyOn(cardGateway, 'refund').mockResolvedValueOnce({ success: false, reason: 'Gateway down' });
    const res = await cancel(order.id, buyer.token, { reason: 'Передумал' });
    expect(res.status).toBe(502);
    const { rows } = await ctx.pool.query('SELECT status, reason FROM refunds WHERE order_id = $1', [order.id]);
    expect(rows).toEqual([{ status: 'failed', reason: 'Передумал' }]);
    const after = await request(ctx.app).get(`/orders/${order.id}`).set(bearer(buyer.token));
    expect(after.body.order).toMatchObject({ status: 'paid', cancelReason: null });
  });
});
