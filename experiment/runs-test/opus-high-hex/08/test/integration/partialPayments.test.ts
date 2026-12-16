import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Container } from '../../src/bootstrap/container';
import { ADMIN, type Client, login, registerCustomer, resetData, startTestApp, VALID_CARD } from './helpers';

let container: Container;
let admin: Client;
let buyer: Client;
let productId: string;

const BUYER_EMAIL = 'parts-buyer@example.com';
const REFUND_FAILING_CARD = { ...VALID_CARD, cardNumber: '4000000000000259' };
const TOTAL = 30_000; // 300 ₽ — без скидки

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
  productId = (await admin.post('/products', { name: 'Чайник', priceKopecks: 15_000, stock: 10 })).body.id;
});

async function placeOrder(): Promise<string> {
  await buyer.post('/cart/items', { productId, quantity: 2 });
  const res = await buyer.post('/orders');
  expect(res.status).toBe(201);
  expect(res.body.totalKopecks).toBe(TOTAL);
  return res.body.id;
}

const order = async (id: string) => (await buyer.get(`/orders/${id}`)).body;
const payCard = (orderId: string, amountKopecks?: number, card = VALID_CARD) =>
  buyer.post(`/orders/${orderId}/payment`, { method: 'card', ...card, ...(amountKopecks === undefined ? {} : { amountKopecks }) });

async function startPaypal(orderId: string, amountKopecks?: number) {
  const started = await buyer.post(`/orders/${orderId}/payment`, { method: 'paypal', ...(amountKopecks === undefined ? {} : { amountKopecks }) });
  expect(started.status).toBe(201);
  const token = new URL(started.body.approvalUrl).searchParams.get('token')!;
  await request(container.app).post('/paypal-sandbox/checkoutnow/approve').send({ token, payerEmail: 'buyer@paypal.test' });
  return { paymentId: started.body.id as string, token };
}

describe('paying an order in parts', () => {
  it('stays awaiting payment until successful payments cover the total', async () => {
    const orderId = await placeOrder();

    const first = await payCard(orderId, 10_000);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ amountKopecks: 10_000, status: 'succeeded' });
    expect(await order(orderId)).toMatchObject({ status: 'pending_payment', paidKopecks: 10_000, remainingKopecks: 20_000, paidAt: null });

    // Без суммы — весь остаток.
    const rest = await payCard(orderId);
    expect(rest.body.amountKopecks).toBe(20_000);
    const paid = await order(orderId);
    expect(paid).toMatchObject({ status: 'paid', paidKopecks: TOTAL, remainingKopecks: 0 });
    expect(paid.paidAt).toBeTruthy();
    expect(paid.payments.map((p: { paymentId: string; amountKopecks: number }) => [p.paymentId, p.amountKopecks])).toEqual([
      [first.body.id, 10_000],
      [rest.body.id, 20_000],
    ]);
  });

  it('accepts different payment methods for the parts', async () => {
    const orderId = await placeOrder();
    const { paymentId } = await startPaypal(orderId, 12_345);
    expect((await buyer.post(`/payments/${paymentId}/capture`)).status).toBe(200);
    expect(await order(orderId)).toMatchObject({ status: 'pending_payment', paidKopecks: 12_345 });

    const card = await payCard(orderId);
    expect(card.body).toMatchObject({ amountKopecks: TOTAL - 12_345, status: 'succeeded' });
    expect(await order(orderId)).toMatchObject({ status: 'paid', paidKopecks: TOTAL });
  });

  it('does not count declined payments', async () => {
    const orderId = await placeOrder();
    const declined = await payCard(orderId, 10_000, { ...VALID_CARD, cardNumber: '4000000000000002' });
    expect(declined.status).toBe(402);
    expect(await order(orderId)).toMatchObject({ status: 'pending_payment', paidKopecks: 0, payments: [] });
  });
});

describe('overpayment', () => {
  it('rejects a part larger than the remaining balance before charging', async () => {
    const orderId = await placeOrder();
    await payCard(orderId, 25_000);

    const over = await payCard(orderId, 5_001);
    expect(over.status).toBe(409);
    expect(over.body.error).toMatchObject({ code: 'payment_exceeds_balance', details: { amountKopecks: 5_001, remainingKopecks: 5_000 } });
    expect(await container.db.query('SELECT 1 FROM payments')).toHaveLength(1);

    expect((await payCard(orderId, 5_000)).status).toBe(201);
    const after = await payCard(orderId, 1);
    expect(after.status).toBe(409);
    expect(after.body.error.code).toBe('order_not_payable');
    expect(await order(orderId)).toMatchObject({ status: 'paid', paidKopecks: TOTAL });
  });

  it('validates the part amount', async () => {
    const orderId = await placeOrder();
    for (const amountKopecks of [0, -100, 10.5]) {
      expect((await payCard(orderId, amountKopecks)).status).toBe(400);
    }
    expect((await buyer.post(`/orders/${orderId}/payment`, { method: 'paypal', amountKopecks: TOTAL + 1 })).status).toBe(409);
    expect(await container.db.query('SELECT 1 FROM payments')).toEqual([]);
  });

  it('does not capture a PayPal payment that no longer fits the balance', async () => {
    const orderId = await placeOrder();
    const { paymentId, token } = await startPaypal(orderId); // на всю сумму
    expect((await payCard(orderId, 10_000)).status).toBe(201); // пока покупатель был в PayPal, часть оплачена картой

    const capture = await buyer.post(`/payments/${paymentId}/capture`);
    expect(capture.status).toBe(409);
    expect(capture.body.error.code).toBe('payment_exceeds_balance');
    expect((await buyer.get(`/payments/${paymentId}`)).body).toMatchObject({ status: 'declined', failureReason: 'exceeds_order_balance' });
    // Деньги в PayPal не списаны.
    expect((await request(container.app).get('/paypal-sandbox/checkoutnow').query({ token })).body.status).toBe('APPROVED');
    expect(await order(orderId)).toMatchObject({ status: 'pending_payment', paidKopecks: 10_000 });
  });

  it('lets only payments that fit the balance through when parts are paid concurrently', async () => {
    const orderId = await placeOrder();
    const results = await Promise.all([payCard(orderId, 20_000), payCard(orderId, 20_000), payCard(orderId, 10_000)]);
    const ok = results.filter((r) => r.status === 201);
    expect(results.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    const paidSum = ok.reduce((sum, r) => sum + (r.body.amountKopecks as number), 0);
    expect(paidSum).toBeLessThanOrEqual(TOTAL);
    expect((await order(orderId)).paidKopecks).toBe(paidSum);
    const rows = await container.db.query<{ paid: string }>("SELECT coalesce(sum(amount_kopecks), 0) AS paid FROM payments WHERE status = 'succeeded'");
    expect(Number(rows[0]!.paid)).toBe(paidSum);
  });
});

describe('cancelling a partially or fully paid order', () => {
  it('refunds every successful part of a partially paid order', async () => {
    const orderId = await placeOrder();
    const a = (await payCard(orderId, 7_000)).body.id;
    const b = (await payCard(orderId, 3_000)).body.id;

    const res = await buyer.post(`/orders/${orderId}/cancel`, { reason: 'Передумал' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect(res.body.refunds.map((r: { paymentId: string; amountKopecks: number }) => [r.paymentId, r.amountKopecks]).sort()).toEqual(
      [[a, 7_000], [b, 3_000]].sort(),
    );
    for (const id of [a, b]) expect((await buyer.get(`/payments/${id}`)).body.status).toBe('refunded');

    const mail = container.mailer.sent[0]!.body;
    expect(mail).toContain('Мы вернули 70,00 ₽ на банковскую карту.');
    expect(mail).toContain('Мы вернули 30,00 ₽ на банковскую карту.');
  });

  it('refunds each part through the provider it was paid with', async () => {
    const orderId = await placeOrder();
    const { paymentId: paypalId } = await startPaypal(orderId, 10_000);
    await buyer.post(`/payments/${paypalId}/capture`);
    const cardId = (await payCard(orderId)).body.id;
    expect((await order(orderId)).status).toBe('paid');

    expect((await buyer.post(`/orders/${orderId}/cancel`, { reason: 'Передумал' })).status).toBe(200);
    const refunds = await container.db.query<{ payment_id: string; method: string; amount_kopecks: string }>(
      'SELECT payment_id, method, amount_kopecks FROM refunds ORDER BY amount_kopecks',
    );
    expect(refunds).toEqual([
      { payment_id: paypalId, method: 'paypal', amount_kopecks: '10000' },
      { payment_id: cardId, method: 'card', amount_kopecks: '20000' },
    ]);
    const mail = container.mailer.sent[0]!.body;
    expect(mail).toContain('Мы вернули 100,00 ₽ на счёт PayPal.');
    expect(mail).toContain('Мы вернули 200,00 ₽ на банковскую карту.');
  });

  it('cancels nothing if one of the refunds fails; a retry does not refund the other part twice', async () => {
    const orderId = await placeOrder();
    const ok = (await payCard(orderId, 10_000)).body.id;
    const failing = (await payCard(orderId, 20_000, REFUND_FAILING_CARD)).body.id;

    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await buyer.post(`/orders/${orderId}/cancel`, { reason: 'Передумал' });
      expect(res.status).toBe(502);
      // На повторе первый платёж не отклоняется как «уже возвращённый»: возврат у провайдера идемпотентен.
      expect(res.body.error.details.reason).toBe('refund_declined_by_issuer');
    }
    expect(await order(orderId)).toMatchObject({ status: 'paid', paidKopecks: TOTAL, refunds: [] });
    for (const id of [ok, failing]) expect((await buyer.get(`/payments/${id}`)).body.status).toBe('succeeded');
    expect(await container.db.query('SELECT 1 FROM refunds')).toEqual([]);
    expect(container.mailer.sent).toEqual([]);
  });
});

describe('minimum payment amount with parts', () => {
  it('applies to the order total; a single part may be smaller than the minimum', async () => {
    const orderId = await placeOrder(); // 300 ₽
    expect((await payCard(orderId, 5_000)).status).toBe(201); // часть 50 ₽
    expect((await payCard(orderId)).status).toBe(201);
    expect((await order(orderId)).status).toBe('paid');
  });
});
