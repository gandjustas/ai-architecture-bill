import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Container } from '../../src/bootstrap/container';
import { ADMIN, type Client, login, registerCustomer, registerWithRole, resetData, startTestApp, VALID_CARD } from './helpers';

let container: Container;
let admin: Client;
let manager: Client;
let support: Client;
let buyer: Client;
let productId: string;

const BUYER_EMAIL = 'assembly-buyer@example.com';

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
  support = await registerWithRole(container, admin, 'support@shop.local', 'support');
  buyer = await registerCustomer(container, BUYER_EMAIL);
  const res = await admin.post('/products', { name: 'Холодильник', priceKopecks: 4_500_000, stock: 5 });
  productId = res.body.id;
});

async function stock(): Promise<number> {
  return (await request(container.app).get(`/products/${productId}`)).body.stock;
}

async function placeOrder(): Promise<string> {
  await buyer.post('/cart/items', { productId, quantity: 2 });
  const res = await buyer.post('/orders');
  expect(res.status).toBe(201);
  return res.body.id;
}

async function payByCard(orderId: string): Promise<string> {
  const res = await buyer.post(`/orders/${orderId}/payment`, { method: 'card', ...VALID_CARD });
  expect(res.status).toBe(201);
  return res.body.id;
}

async function refunds(): Promise<{ reason: string }[]> {
  return container.db.query('SELECT reason FROM refunds');
}

describe('starting assembly', () => {
  it('is done by a manager or an admin and is shown on the order', async () => {
    const orderId = await placeOrder();
    const before = (await buyer.get(`/orders/${orderId}`)).body;
    expect(before).toMatchObject({ assemblyStarted: false, assemblyStartedAt: null });

    const res = await manager.post(`/orders/${orderId}/assembly`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'pending_payment', assemblyStarted: true });
    expect(res.body.assemblyStartedAt).toBeTruthy();

    const again = await admin.post(`/orders/${orderId}/assembly`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('assembly_already_started');

    const other = await placeOrder();
    expect((await admin.post(`/orders/${other}/assembly`)).status).toBe(200);
  });

  it('is forbidden for customers and support', async () => {
    const orderId = await placeOrder();
    expect((await buyer.post(`/orders/${orderId}/assembly`)).status).toBe(403);
    expect((await support.post(`/orders/${orderId}/assembly`)).status).toBe(403);
    expect((await buyer.get(`/orders/${orderId}`)).body.assemblyStarted).toBe(false);
  });

  it('is not possible for cancelled or delivered orders; delivery marks the order as assembled', async () => {
    const cancelled = await placeOrder();
    await buyer.post(`/orders/${cancelled}/cancel`, { reason: 'Передумал' });
    const res = await manager.post(`/orders/${cancelled}/assembly`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('order_not_assemblable');

    const delivered = await placeOrder();
    await payByCard(delivered);
    const deliveredRes = await admin.post(`/orders/${delivered}/deliver`);
    expect(deliveredRes.body).toMatchObject({ status: 'delivered', assemblyStarted: true });
    expect((await manager.post(`/orders/${delivered}/assembly`)).status).toBe(409);
  });
});

describe('cancellation and assembly', () => {
  it('allows cancelling a paid order with a refund while assembly has not started', async () => {
    const orderId = await placeOrder();
    await payByCard(orderId);
    const res = await buyer.post(`/orders/${orderId}/cancel`, { reason: 'Нашёл дешевле' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', cancellationReason: 'Нашёл дешевле' });
    expect(await refunds()).toEqual([{ reason: 'Нашёл дешевле' }]);
  });

  it('forbids cancelling a paid order after assembly started — for the customer and for the admin', async () => {
    const orderId = await placeOrder();
    const paymentId = await payByCard(orderId);
    await manager.post(`/orders/${orderId}/assembly`);

    for (const client of [buyer, admin]) {
      const res = await client.post(`/orders/${orderId}/cancel`, { reason: 'Передумал' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('order_assembly_started');
    }
    expect((await buyer.get(`/orders/${orderId}`)).body).toMatchObject({ status: 'paid', refundId: null });
    expect((await buyer.get(`/payments/${paymentId}`)).body.status).toBe('succeeded');
    expect(await refunds()).toEqual([]);
    expect(await stock()).toBe(3);
    expect(container.mailer.sent).toEqual([]);
  });

  it('forbids cancelling an unpaid order after assembly started', async () => {
    const orderId = await placeOrder();
    await admin.post(`/orders/${orderId}/assembly`);
    const res = await buyer.post(`/orders/${orderId}/cancel`, { reason: 'Передумал' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('order_assembly_started');
    expect((await buyer.get(`/orders/${orderId}`)).body.status).toBe('pending_payment');
    expect(await stock()).toBe(3);

    // Оплатить такой заказ по-прежнему можно.
    await payByCard(orderId);
    expect((await buyer.get(`/orders/${orderId}`)).body).toMatchObject({ status: 'paid', assemblyStarted: true });
  });

  it('lets only one of a concurrent cancellation and assembly start win', async () => {
    const orderId = await placeOrder();
    await payByCard(orderId);
    const [cancel, assembly] = await Promise.all([
      buyer.post(`/orders/${orderId}/cancel`, { reason: 'Передумал' }),
      manager.post(`/orders/${orderId}/assembly`),
    ]);
    expect([cancel.status, assembly.status].sort()).toEqual([200, 409]);
    const order = (await buyer.get(`/orders/${orderId}`)).body;
    if (cancel.status === 200) {
      expect(order).toMatchObject({ status: 'cancelled', assemblyStarted: false });
      expect(await refunds()).toHaveLength(1);
    } else {
      expect(order).toMatchObject({ status: 'paid', assemblyStarted: true });
      expect(await refunds()).toEqual([]);
    }
  });
});

describe('cancellation reason', () => {
  it('is required and validated before anything is refunded', async () => {
    const orderId = await placeOrder();
    await payByCard(orderId);

    for (const body of [{}, { reason: '' }, { reason: '   ' }, { reason: 'x'.repeat(256) }]) {
      const res = await buyer.post(`/orders/${orderId}/cancel`, body);
      expect(res.status).toBe(400);
    }
    expect((await buyer.get(`/orders/${orderId}`)).body.status).toBe('paid');
    expect(await refunds()).toEqual([]);
  });

  it('goes to the refund, the order and the customer notification', async () => {
    const orderId = await placeOrder();
    await payByCard(orderId);

    const res = await admin.post(`/orders/${orderId}/cancel`, { reason: '  Товара нет   на складе ' });
    expect(res.status).toBe(200);
    expect(res.body.cancellationReason).toBe('Товара нет на складе');
    expect(await refunds()).toEqual([{ reason: 'Товара нет на складе' }]);

    expect(container.mailer.sent).toHaveLength(1);
    const mail = container.mailer.sent[0]!;
    expect(mail.to).toBe(BUYER_EMAIL);
    expect(mail.body).toContain('Магазин отменил ваш заказ');
    expect(mail.body).toContain('Причина отмены: Товара нет на складе');
  });

  it('is sent for an unpaid order too', async () => {
    const orderId = await placeOrder();
    await buyer.post(`/orders/${orderId}/cancel`, { reason: 'Ошибся адресом' });
    expect(container.mailer.sent[0]!.body).toContain('Причина отмены: Ошибся адресом');
    expect((await buyer.get('/notifications')).body[0].body).toContain('Причина отмены: Ошибся адресом');
  });

  it('is passed to PayPal with the refund', async () => {
    const orderId = await placeOrder();
    const started = await buyer.post(`/orders/${orderId}/payment`, { method: 'paypal' });
    const token = new URL(started.body.approvalUrl).searchParams.get('token');
    await request(container.app).post('/paypal-sandbox/checkoutnow/approve').send({ token, payerEmail: 'buyer@paypal.test' });
    expect((await buyer.post(`/payments/${started.body.id}/capture`)).status).toBe(200);

    expect((await buyer.post(`/orders/${orderId}/cancel`, { reason: 'Долгая доставка' })).status).toBe(200);
    const rows = await container.db.query<{ reason: string; method: string }>('SELECT reason, method FROM refunds');
    expect(rows).toEqual([{ reason: 'Долгая доставка', method: 'paypal' }]);
  });
});
