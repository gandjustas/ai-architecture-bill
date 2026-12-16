import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Container } from '../../src/bootstrap/container';
import { ADMIN, type Client, login, registerCustomer, registerWithRole, resetData, startTestApp, VALID_CARD } from './helpers';

let container: Container;
let admin: Client;
let manager: Client;
let buyer: Client;
let kettle: string; // 1000 ₽
let mug: string; // 500 ₽

const REFUND_FAILING_CARD = { ...VALID_CARD, cardNumber: '4000000000000259' };
// 3 чайника + 2 кружки = 4000 ₽, промокод SALE20: скидка 800 ₽, к оплате 3200 ₽.
const TOTAL = 320_000;

beforeAll(async () => {
  container = await startTestApp();
});

afterAll(async () => {
  await container.close();
});

beforeEach(async () => {
  await resetData(container);
  admin = await login(container, ADMIN.email, ADMIN.password);
  manager = await registerWithRole(container, admin, 'manager@shop.local', 'manager');
  buyer = await registerCustomer(container, 'buyer@example.com');
  kettle = (await admin.post('/products', { name: 'Чайник', priceKopecks: 100_000, stock: 10 })).body.id;
  mug = (await admin.post('/products', { name: 'Кружка', priceKopecks: 50_000, stock: 10 })).body.id;
});

async function placeOrder(): Promise<string> {
  await buyer.post('/cart/items', { productId: kettle, quantity: 3 });
  await buyer.post('/cart/items', { productId: mug, quantity: 2 });
  const res = await buyer.post('/orders', { promoCode: 'SALE20' });
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({ subtotalKopecks: 400_000, totalKopecks: TOTAL });
  return res.body.id;
}

async function paidByCard(card = VALID_CARD): Promise<{ orderId: string; paymentId: string }> {
  const orderId = await placeOrder();
  const pay = await buyer.post(`/orders/${orderId}/payment`, { method: 'card', ...card });
  expect(pay.status).toBe(201);
  return { orderId, paymentId: pay.body.id };
}

async function payPaypal(orderId: string, amountKopecks?: number): Promise<string> {
  const started = await buyer.post(`/orders/${orderId}/payment`, { method: 'paypal', ...(amountKopecks ? { amountKopecks } : {}) });
  const token = new URL(started.body.approvalUrl).searchParams.get('token')!;
  await request(container.app).post('/paypal-sandbox/checkoutnow/approve').send({ token, payerEmail: 'buyer@paypal.test' });
  expect((await buyer.post(`/payments/${started.body.id}/capture`)).status).toBe(200);
  return started.body.id;
}

const returnItems = (client: Client, orderId: string, items: object[], reason = 'Брак') =>
  client.post(`/orders/${orderId}/returns`, { items, reason });
const stock = async (id: string) => (await request(container.app).get(`/products/${id}`)).body.stock as number;
const payment = async (id: string) => (await buyer.get(`/payments/${id}`)).body;

describe('returning part of an order', () => {
  it('refunds the returned items with the order discount and keeps the order', async () => {
    const { orderId, paymentId } = await paidByCard();
    expect(await stock(kettle)).toBe(7);

    const res = await returnItems(manager, orderId, [{ productId: kettle, quantity: 1 }]);
    expect(res.status).toBe(201);
    // 1000 ₽ минус 20 % скидки заказа.
    expect(res.body.return).toMatchObject({
      items: [{ productId: kettle, quantity: 1 }],
      amountKopecks: 80_000,
      currency: 'RUB',
      reason: 'Брак',
      refunds: [{ paymentId, amountKopecks: 80_000 }],
    });
    expect(res.body.order).toMatchObject({ status: 'paid', refundedKopecks: 80_000, paidKopecks: TOTAL });
    expect(res.body.order.items.find((i: { productId: string }) => i.productId === kettle).returnedQuantity).toBe(1);

    expect(await stock(kettle)).toBe(8);
    expect(await payment(paymentId)).toMatchObject({ status: 'succeeded', refundedKopecks: 80_000 });
    expect(await container.db.query('SELECT payment_id, amount_kopecks FROM refunds')).toEqual([
      { payment_id: paymentId, amount_kopecks: '80000' },
    ]);
    expect((await buyer.get(`/orders/${orderId}`)).body.returns).toHaveLength(1);
  });

  it('allows several returns, together never more than was paid', async () => {
    const { orderId, paymentId } = await paidByCard();
    const amounts: number[] = [];
    for (const items of [
      [{ productId: kettle, quantity: 1 }],
      [{ productId: mug, quantity: 1 }],
      [
        { productId: kettle, quantity: 2 },
        { productId: mug, quantity: 1 },
      ],
    ]) {
      const res = await returnItems(manager, orderId, items);
      expect(res.status).toBe(201);
      amounts.push(res.body.return.amountKopecks);
    }
    expect(amounts).toEqual([80_000, 40_000, 200_000]);
    expect(amounts.reduce((s, a) => s + a, 0)).toBe(TOTAL);

    const more = await returnItems(manager, orderId, [{ productId: mug, quantity: 1 }]);
    expect(more.status).toBe(409);
    expect(more.body.error.code).toBe('return_quantity_exceeded');
    expect(await payment(paymentId)).toMatchObject({ status: 'refunded', refundedKopecks: TOTAL });
    expect(await stock(kettle)).toBe(10);
    expect(await stock(mug)).toBe(10);
    expect((await buyer.get(`/orders/${orderId}`)).body).toMatchObject({ status: 'paid', refundedKopecks: TOTAL });
  });

  it('spreads the refund over the payments of the order, each through its provider', async () => {
    const orderId = await placeOrder();
    const card = (await buyer.post(`/orders/${orderId}/payment`, { method: 'card', ...VALID_CARD, amountKopecks: 100_000 })).body.id;
    const paypal = await payPaypal(orderId); // остаток 2200 ₽
    expect((await buyer.get(`/orders/${orderId}`)).body.status).toBe('paid');

    const first = await returnItems(admin, orderId, [{ productId: kettle, quantity: 2 }]); // 1600 ₽
    expect(first.status).toBe(201);
    expect(first.body.return.refunds).toEqual([
      { refundId: expect.any(String), paymentId: card, amountKopecks: 100_000 },
      { refundId: expect.any(String), paymentId: paypal, amountKopecks: 60_000 },
    ]);
    const second = await returnItems(admin, orderId, [{ productId: mug, quantity: 2 }]); // 800 ₽
    expect(second.body.return.refunds).toEqual([{ refundId: expect.any(String), paymentId: paypal, amountKopecks: 80_000 }]);

    expect(await container.db.query('SELECT method, amount_kopecks FROM refunds ORDER BY created_at, amount_kopecks DESC')).toEqual([
      { method: 'card', amount_kopecks: '100000' },
      { method: 'paypal', amount_kopecks: '60000' },
      { method: 'paypal', amount_kopecks: '80000' },
    ]);
    expect(await payment(card)).toMatchObject({ status: 'refunded', refundedKopecks: 100_000 });
    expect(await payment(paypal)).toMatchObject({ status: 'succeeded', refundedKopecks: 140_000 });
  });

  it('is possible for a delivered order', async () => {
    const { orderId } = await paidByCard();
    expect((await admin.post(`/orders/${orderId}/deliver`)).status).toBe(200);
    const res = await returnItems(manager, orderId, [{ productId: mug, quantity: 2 }]);
    expect(res.status).toBe(201);
    expect(res.body.order.status).toBe('delivered');
  });

  it('refunds only the rest of the payments when the order is cancelled afterwards', async () => {
    const { orderId, paymentId } = await paidByCard();
    await returnItems(manager, orderId, [{ productId: kettle, quantity: 1 }]);

    const cancel = await buyer.post(`/orders/${orderId}/cancel`, { reason: 'Передумал' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.refunds.map((r: { amountKopecks: number; returnId: string | null }) => [r.amountKopecks, r.returnId === null])).toEqual([
      [80_000, false],
      [TOTAL - 80_000, true],
    ]);
    expect(await payment(paymentId)).toMatchObject({ status: 'refunded', refundedKopecks: TOTAL });
    expect(await stock(kettle)).toBe(10);
    expect(await stock(mug)).toBe(10);
    expect(container.mailer.sent[0]!.body).toContain('Мы вернули 2 400,00 ₽ на банковскую карту.');
  });
});

describe('who may return items', () => {
  it('is a manager or an admin of the order region', async () => {
    const { orderId } = await paidByCard();

    const own = await returnItems(buyer, orderId, [{ productId: kettle, quantity: 1 }]);
    expect(own.status).toBe(403);
    expect(own.body.error.code).toBe('order_return_forbidden');
    const support = await registerWithRole(container, admin, 'support@shop.local', 'support');
    expect((await returnItems(support, orderId, [{ productId: kettle, quantity: 1 }])).status).toBe(404);
    const foreign = await registerWithRole(container, admin, 'manager-spb@shop.local', 'manager', 'RU-SPE');
    expect((await returnItems(foreign, orderId, [{ productId: kettle, quantity: 1 }])).status).toBe(404);

    expect(await container.db.query('SELECT 1 FROM refunds')).toEqual([]);
    expect(await stock(kettle)).toBe(7);
    expect((await returnItems(admin, orderId, [{ productId: kettle, quantity: 1 }])).status).toBe(201);
  });
});

describe('validation and failures', () => {
  it('rejects bad requests and orders that cannot be returned', async () => {
    const { orderId } = await paidByCard();
    const cases: [object, number, string][] = [
      [{ items: [], reason: 'Брак' }, 400, 'empty_return'],
      [{ items: [{ productId: kettle, quantity: 0 }], reason: 'Брак' }, 400, 'invalid_quantity'],
      [{ items: [{ productId: kettle }], reason: 'Брак' }, 400, 'invalid_field'],
      [{ items: [{ productId: kettle, quantity: 1 }] }, 400, 'invalid_field'],
      [{ items: [{ productId: kettle, quantity: 1 }], reason: ' ' }, 400, 'invalid_return_reason'],
      [{ items: [{ productId: '00000000-0000-0000-0000-000000000000', quantity: 1 }], reason: 'Брак' }, 400, 'return_item_not_in_order'],
      [{ items: [{ productId: kettle, quantity: 4 }], reason: 'Брак' }, 409, 'return_quantity_exceeded'],
    ];
    for (const [body, status, code] of cases) {
      const res = await manager.post(`/orders/${orderId}/returns`, body);
      expect([res.status, res.body.error?.code]).toEqual([status, code]);
    }

    await buyer.post('/cart/items', { productId: kettle, quantity: 1 });
    const unpaid = (await buyer.post('/orders')).body.id;
    const res = await returnItems(manager, unpaid, [{ productId: kettle, quantity: 1 }]);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('order_not_returnable');

    expect(await container.db.query('SELECT 1 FROM refunds')).toEqual([]);
    expect(await stock(kettle)).toBe(6);
  });

  it('changes nothing when the provider declines a refund', async () => {
    const { orderId, paymentId } = await paidByCard(REFUND_FAILING_CARD);
    const res = await returnItems(manager, orderId, [{ productId: kettle, quantity: 1 }]);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('refund_failed');
    expect((await buyer.get(`/orders/${orderId}`)).body).toMatchObject({ returns: [], refunds: [], refundedKopecks: 0 });
    expect(await payment(paymentId)).toMatchObject({ status: 'succeeded', refundedKopecks: 0 });
    expect(await stock(kettle)).toBe(7);
  });

  it('serializes concurrent returns so that items are not returned twice', async () => {
    const { orderId } = await paidByCard();
    const results = await Promise.all(
      Array.from({ length: 3 }, () => returnItems(manager, orderId, [{ productId: kettle, quantity: 2 }])),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await stock(kettle)).toBe(9);
    const refunded = await container.db.query<{ sum: string }>('SELECT sum(amount_kopecks) AS sum FROM refunds');
    expect(Number(refunded[0]!.sum)).toBe(160_000);
  });
});
