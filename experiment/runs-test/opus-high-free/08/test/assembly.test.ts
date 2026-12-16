import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { STUB_CARDS } from '../src/payment/gateway';
import {
  TestContext,
  bearer,
  card,
  createAdmin,
  createStaff,
  pendingOrder,
  registerCustomer,
  resetData,
  setupTestContext,
  stockOf,
} from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setupTestContext();
});

afterAll(async () => {
  await ctx.pool.end();
});

beforeEach(async () => {
  await resetData(ctx.pool);
  ctx.notifier.clear();
});

const startAssembly = (orderId: number, token: string) =>
  request(ctx.app).post(`/orders/${orderId}/assembly/start`).set(bearer(token));
const cancel = (orderId: number, token: string, body: object = { reason: 'Found it cheaper elsewhere' }) =>
  request(ctx.app).post(`/orders/${orderId}/cancel`).set(bearer(token)).send(body);
const getOrder = async (orderId: number, token: string) =>
  (await request(ctx.app).get(`/orders/${orderId}`).set(bearer(token)).expect(200)).body.order;
const payByCard = (orderId: number, token: string, number?: string) =>
  request(ctx.app).post(`/orders/${orderId}/pay`).set(bearer(token)).send({ method: 'card', card: card(number) });

async function paidOrder(cardNumber?: string) {
  const o = await pendingOrder(ctx, 15000, 2);
  const pay = await payByCard(o.order.id, o.customer.token, cardNumber).expect(200);
  return { ...o, payment: pay.body.payment as { transactionId: string } };
}

describe('starting assembly', () => {
  it('an admin marks that assembly has started', async () => {
    const { admin, customer, order } = await paidOrder();
    const res = await startAssembly(order.id, admin.token).expect(200);
    expect(res.body.order.assemblyStartedAt).toBeTruthy();
    expect(res.body.order.status).toBe('paid');
    expect((await getOrder(order.id, customer.token)).assemblyStartedAt).toBe(res.body.order.assemblyStartedAt);

    const again = await startAssembly(order.id, admin.token).expect(409);
    expect(again.body.error.code).toBe('assembly_already_started');
  });

  it('can start before payment, and the order can still be paid afterwards', async () => {
    const { admin, customer, order } = await pendingOrder(ctx, 15000, 1);
    await startAssembly(order.id, admin.token).expect(200);
    const pay = await payByCard(order.id, customer.token).expect(200);
    expect(pay.body.order).toMatchObject({ status: 'paid' });
    expect(pay.body.order.assemblyStartedAt).toBeTruthy();
  });

  it('only admins may start it', async () => {
    const { customer, order } = await paidOrder();
    await startAssembly(order.id, customer.token).expect(403);
    await startAssembly(order.id, (await createStaff(ctx, 'manager')).token).expect(403);
    await startAssembly(order.id, (await createStaff(ctx, 'support')).token).expect(403);
  });

  it('not for cancelled, delivered or unknown orders', async () => {
    const admin = await createAdmin(ctx);
    const cancelled = await pendingOrder(ctx);
    await cancel(cancelled.order.id, cancelled.customer.token).expect(200);
    expect((await startAssembly(cancelled.order.id, admin.token).expect(409)).body.error.code).toBe('order_cancelled');

    const delivered = await paidOrder();
    await request(ctx.app).post(`/orders/${delivered.order.id}/deliver`).set(bearer(admin.token)).expect(200);
    expect((await startAssembly(delivered.order.id, admin.token).expect(409)).body.error.code).toBe('order_delivered');

    await startAssembly(9999, admin.token).expect(404);
  });

  it('delivery implies assembly', async () => {
    const { admin, order } = await paidOrder();
    const res = await request(ctx.app).post(`/orders/${order.id}/deliver`).set(bearer(admin.token)).expect(200);
    expect(res.body.order.assemblyStartedAt).toBeTruthy();
  });
});

describe('cancellation rules with assembly', () => {
  it('a paid order is cancelled and refunded while assembly has not started', async () => {
    const { customer, order, product } = await paidOrder();
    const res = await cancel(order.id, customer.token).expect(200);
    expect(res.body.order).toMatchObject({ status: 'cancelled', cancellationReason: 'Found it cheaper elsewhere' });
    expect(res.body.refunds[0].status).toBe('succeeded');
    expect(await stockOf(ctx.app, product.id)).toBe(10);
  });

  it('a paid order cannot be cancelled once assembly has started — by anyone', async () => {
    const { admin, customer, order, product, payment } = await paidOrder();
    await startAssembly(order.id, admin.token).expect(200);

    for (const token of [customer.token, admin.token]) {
      const res = await cancel(order.id, token).expect(409);
      expect(res.body.error.code).toBe('assembly_started');
    }
    const after = await getOrder(order.id, customer.token);
    expect(after.status).toBe('paid');
    expect(after.refunds).toEqual([]);
    expect(ctx.cardGateway.isRefunded(payment.transactionId)).toBe(false);
    expect(await stockOf(ctx.app, product.id)).toBe(8);
    expect(ctx.notifier.sent).toEqual([]);
  });

  it('an unpaid order cannot be cancelled once assembly has started either', async () => {
    const { admin, customer, order, product } = await pendingOrder(ctx, 15000, 1);
    await startAssembly(order.id, admin.token).expect(200);
    expect((await cancel(order.id, customer.token).expect(409)).body.error.code).toBe('assembly_started');
    expect((await getOrder(order.id, customer.token)).status).toBe('pending');
    expect(await stockOf(ctx.app, product.id)).toBe(9);
  });

  it('assembly start and cancellation racing: exactly one wins', async () => {
    const { admin, customer, order } = await paidOrder();
    const [assembly, cancellation] = await Promise.all([startAssembly(order.id, admin.token), cancel(order.id, customer.token)]);
    const after = await getOrder(order.id, customer.token);
    if (cancellation.status === 200) {
      expect(assembly.status).toBe(409);
      expect(after.status).toBe('cancelled');
      expect(after.assemblyStartedAt).toBeNull();
    } else {
      expect(assembly.status).toBe(200);
      expect(cancellation.status).toBe(409);
      expect(after.status).toBe('paid');
    }
  });
});

describe('cancellation reason', () => {
  it('is required', async () => {
    const { customer, order } = await paidOrder();
    for (const body of [{}, { reason: '' }, { reason: '   ' }, { reason: 'x'.repeat(501) }]) {
      await cancel(order.id, customer.token, body).expect(400);
    }
    await request(ctx.app).post(`/orders/${order.id}/cancel`).set(bearer(customer.token)).expect(400);
    expect((await getOrder(order.id, customer.token)).status).toBe('paid');
  });

  it('is stored on the order and the refund, sent to the card gateway and told to the customer', async () => {
    const { customer, order, payment } = await paidOrder();
    const res = await cancel(order.id, customer.token, { reason: '  Delivery takes too long  ' }).expect(200);
    expect(res.body.order).toMatchObject({ cancellationReason: 'Delivery takes too long', cancelledBy: customer.user.id });
    expect(res.body.refunds[0].reason).toBe('Delivery takes too long');
    expect((await getOrder(order.id, customer.token)).refunds[0].reason).toBe('Delivery takes too long');
    expect(ctx.cardGateway.getRefundReason(payment.transactionId)).toBe('Delivery takes too long');

    expect(ctx.notifier.sent).toHaveLength(1);
    expect(ctx.notifier.sent[0]).toMatchObject({ to: customer.user.email, kind: 'order_cancelled_refunded' });
    expect(ctx.notifier.sent[0].body).toContain('Причина: Delivery takes too long');
  });

  it('is sent to PayPal as the note to the payer', async () => {
    const { customer, order } = await pendingOrder(ctx, 15000, 1);
    const start = await request(ctx.app)
      .post(`/orders/${order.id}/pay`)
      .set(bearer(customer.token))
      .send({ method: 'paypal' })
      .expect(201);
    ctx.paypal.approve(start.body.payment.providerOrderId);
    const cap = await request(ctx.app).post(`/orders/${order.id}/paypal/capture`).set(bearer(customer.token)).expect(200);

    await cancel(order.id, customer.token, { reason: 'Wrong size' }).expect(200);
    expect(ctx.paypal.getRefundNote(cap.body.payment.transactionId)).toBe('Wrong size');
  });

  it("records who cancelled: an admin's reason reaches the customer", async () => {
    const { customer, order } = await paidOrder();
    const admin = await createAdmin(ctx);
    const res = await cancel(order.id, admin.token, { reason: 'Item is out of production' }).expect(200);
    expect(res.body.order.cancelledBy).toBe(admin.user.id);
    expect(ctx.notifier.sent[0].to).toBe(customer.user.email);
    expect(ctx.notifier.sent[0].body).toContain('Причина: Item is out of production');
  });

  it('is included when an unpaid order is cancelled', async () => {
    const { customer, order } = await pendingOrder(ctx);
    const res = await cancel(order.id, customer.token, { reason: 'Ordered by mistake' }).expect(200);
    expect(res.body.refunds).toEqual([]);
    expect(ctx.notifier.sent[0]).toMatchObject({ kind: 'order_cancelled' });
    expect(ctx.notifier.sent[0].body).toContain('Причина: Ordered by mistake');
  });

  it('is recorded on a refused refund as well', async () => {
    const { customer, order } = await paidOrder(STUB_CARDS.refundFails);
    await cancel(order.id, customer.token, { reason: 'Changed my mind' }).expect(409);
    const after = await getOrder(order.id, customer.token);
    expect(after.refunds).toEqual([expect.objectContaining({ status: 'failed', reason: 'Changed my mind' })]);
    expect(after.cancellationReason).toBeNull();
  });

  it('other customers still get 404 regardless of the reason', async () => {
    const { order } = await paidOrder();
    const stranger = await registerCustomer(ctx.app);
    await cancel(order.id, stranger.token).expect(404);
  });
});
