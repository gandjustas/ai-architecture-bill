import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Container } from '../../src/bootstrap/container';
import { ADMIN, type Client, login, registerCustomer, resetData, startTestApp, VALID_CARD } from './helpers';

let container: Container;
let admin: Client;
let buyer: Client;
let productId: string;

const BUYER_EMAIL = 'refund-buyer@example.com';
const REFUND_FAILING_CARD = { ...VALID_CARD, cardNumber: '4000000000000259' };

beforeAll(async () => {
  container = await startTestApp();
});

afterAll(async () => {
  await container.close();
});

beforeEach(async () => {
  await resetData(container);
  admin = await login(container, ADMIN.email, ADMIN.password);
  buyer = await registerCustomer(container, BUYER_EMAIL);
  const res = await admin.post('/products', { name: 'Пылесос', priceKopecks: 1_500_099, stock: 5 });
  productId = res.body.id;
});

async function stock(): Promise<number> {
  return (await request(container.app).get(`/products/${productId}`)).body.stock;
}

async function placeOrder(quantity = 2): Promise<{ id: string; totalKopecks: number }> {
  await buyer.post('/cart/items', { productId, quantity });
  const res = await buyer.post('/orders');
  expect(res.status).toBe(201);
  return res.body;
}

async function payByCard(orderId: string, card = VALID_CARD): Promise<string> {
  const res = await buyer.post(`/orders/${orderId}/payment`, { method: 'card', ...card });
  expect(res.status).toBe(201);
  return res.body.id;
}

async function payByPaypal(orderId: string): Promise<string> {
  const started = await buyer.post(`/orders/${orderId}/payment`, { method: 'paypal' });
  const token = new URL(started.body.approvalUrl).searchParams.get('token');
  await request(container.app).post('/paypal-sandbox/checkoutnow/approve').send({ token, payerEmail: 'buyer@paypal.test' });
  const captured = await buyer.post(`/payments/${started.body.id}/capture`);
  expect(captured.status).toBe(200);
  return started.body.id;
}

describe('delivery status', () => {
  it('lets admin mark a paid order as delivered', async () => {
    const order = await placeOrder();
    expect((await admin.post(`/orders/${order.id}/deliver`)).status).toBe(409); // ещё не оплачен
    await payByCard(order.id);

    expect((await buyer.post(`/orders/${order.id}/deliver`)).status).toBe(403);
    const res = await admin.post(`/orders/${order.id}/deliver`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'delivered' });
    expect(res.body.deliveredAt).toBeTruthy();
    expect((await buyer.get(`/orders/${order.id}`)).body.status).toBe('delivered');
  });

  it('does not allow cancelling a delivered order', async () => {
    const order = await placeOrder();
    const paymentId = await payByCard(order.id);
    await admin.post(`/orders/${order.id}/deliver`);

    for (const actor of [buyer, admin]) {
      const res = await actor.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('order_not_cancellable');
    }
    expect(await stock()).toBe(3);
    expect((await buyer.get(`/payments/${paymentId}`)).body.status).toBe('succeeded');
    expect(container.mailer.sent).toEqual([]);
  });
});

describe('cancelling a paid order', () => {
  it('refunds a card payment through the card gateway, returns stock and notifies the customer', async () => {
    const order = await placeOrder(2);
    const paymentId = await payByCard(order.id);
    expect(await stock()).toBe(3);

    const res = await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', payments: [expect.objectContaining({ paymentId })] });
    expect(res.body.refunds).toEqual([{ refundId: expect.any(String), paymentId, amountKopecks: order.totalKopecks, returnId: null }]);

    expect(await stock()).toBe(5);
    const payment = (await buyer.get(`/payments/${paymentId}`)).body;
    expect(payment.status).toBe('refunded');
    expect(payment.refundedAt).toBeTruthy();

    const refunds = await container.db.query<{ id: string; method: string; amount_kopecks: string }>(
      'SELECT id, method, amount_kopecks FROM refunds WHERE payment_id = $1',
      [paymentId],
    );
    expect(refunds).toEqual([{ id: res.body.refunds[0].refundId, method: 'card', amount_kopecks: String(order.totalKopecks) }]);

    expect(container.mailer.sent).toHaveLength(1);
    const mail = container.mailer.sent[0]!;
    expect(mail.to).toBe(BUYER_EMAIL);
    expect(mail.subject).toContain(order.id);
    expect(mail.body).toContain('Мы вернули 27 001,78 ₽ на банковскую карту');

    const notifications = (await buyer.get('/notifications')).body;
    expect(notifications).toEqual([expect.objectContaining({ topic: 'order_cancelled', status: 'sent', address: BUYER_EMAIL })]);
  });

  it('refunds a PayPal payment through PayPal', async () => {
    const order = await placeOrder(1);
    const paymentId = await payByPaypal(order.id);

    const res = await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(await stock()).toBe(5);

    const refunds = await container.db.query<{ method: string; provider_refund_id: string }>(
      'SELECT method, provider_refund_id FROM refunds WHERE payment_id = $1',
      [paymentId],
    );
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.method).toBe('paypal');
    expect(refunds[0]!.provider_refund_id).not.toMatch(/^stub_refund_/); // не карточный шлюз
    expect((await buyer.get(`/payments/${paymentId}`)).body.status).toBe('refunded');
    expect(container.mailer.sent[0]!.body).toContain('на счёт PayPal');
  });

  it('lets admin cancel a customer\'s paid order; the customer is notified', async () => {
    const order = await placeOrder();
    await payByCard(order.id);
    const res = await admin.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' });
    expect(res.status).toBe(200);
    expect(container.mailer.sent).toHaveLength(1);
    expect(container.mailer.sent[0]!.to).toBe(BUYER_EMAIL);
    expect(container.mailer.sent[0]!.body).toContain('Магазин отменил ваш заказ');
  });

  it('keeps the order paid and stock unchanged when the provider rejects the refund', async () => {
    const order = await placeOrder();
    const paymentId = await payByCard(order.id, REFUND_FAILING_CARD);

    const res = await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('refund_failed');

    expect((await buyer.get(`/orders/${order.id}`)).body).toMatchObject({ status: 'paid', refunds: [] });
    expect(await stock()).toBe(3);
    expect((await buyer.get(`/payments/${paymentId}`)).body.status).toBe('succeeded');
    expect(await container.db.query('SELECT 1 FROM refunds')).toEqual([]);
    expect(container.mailer.sent).toEqual([]);
  });

  it('refunds only once when two cancellations race', async () => {
    const order = await placeOrder();
    await payByCard(order.id);
    const results = await Promise.all([buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' }), admin.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await container.db.query('SELECT 1 FROM refunds')).toHaveLength(1);
    expect(await stock()).toBe(5);
    expect(container.mailer.sent).toHaveLength(1);
  });
});

describe('cancelling an unpaid order', () => {
  it('returns stock, creates no refund and notifies the customer', async () => {
    const order = await placeOrder();
    const res = await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' });
    expect(res.status).toBe(200);
    expect(res.body.refunds).toEqual([]);
    expect(await stock()).toBe(5);
    expect(await container.db.query('SELECT 1 FROM refunds')).toEqual([]);
    expect(container.mailer.sent).toHaveLength(1);
    expect(container.mailer.sent[0]!.body).toContain('Заказ не был оплачен');
  });
});
