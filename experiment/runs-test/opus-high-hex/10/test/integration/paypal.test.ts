import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Container } from '../../src/bootstrap/container';
import { ADMIN, type Client, login, registerCustomer, resetData, startTestApp, VALID_CARD } from './helpers';

let container: Container;
let admin: Client;
let buyer: Client;
let productId: string;

beforeAll(async () => {
  container = await startTestApp();
});

afterAll(async () => {
  await container.close();
});

beforeEach(async () => {
  await resetData(container);
  admin = await login(container, ADMIN.email, ADMIN.password);
  buyer = await registerCustomer(container, 'paypal-buyer@example.com');
  const res = await admin.post('/products', { name: 'Наушники', priceKopecks: 1_234_567, stock: 5 });
  productId = res.body.id;
});

async function placeOrder(quantity = 1): Promise<{ id: string; totalKopecks: number }> {
  await buyer.post('/cart/items', { productId, quantity });
  const res = await buyer.post('/orders');
  expect(res.status).toBe(201);
  return res.body;
}

async function startPaypal(orderId: string, by: Client = buyer) {
  return by.post(`/orders/${orderId}/payment`, { method: 'paypal', returnUrl: 'https://shop.example/paypal/return' });
}

function tokenOf(approvalUrl: string): string {
  return new URL(approvalUrl).searchParams.get('token')!;
}

/** Покупатель подтверждает оплату на «сайте PayPal» (песочница заглушки). */
function approveOnPaypal(approvalUrl: string, payerEmail = 'buyer@paypal.test') {
  return request(container.app).post('/paypal-sandbox/checkoutnow/approve').send({ token: tokenOf(approvalUrl), payerEmail });
}

async function orderStatus(orderId: string): Promise<string> {
  return (await buyer.get(`/orders/${orderId}`)).body.status;
}

describe('PayPal payments', () => {
  it('lets the customer pay with PayPal: start → approve at PayPal → capture', async () => {
    const order = await placeOrder(2);

    const started = await startPaypal(order.id);
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({
      orderId: order.id,
      method: 'paypal',
      status: 'pending',
      amountKopecks: 2_222_221, // 24 691,34 ₽ − 10% за крупный заказ
      cardLast4: null,
    });
    expect(started.body.approvalUrl).toMatch(/\/paypal-sandbox\/checkoutnow\?token=/);
    expect(await orderStatus(order.id)).toBe('pending_payment');

    // PayPal видит сумму в своём формате — рублях с копейками
    const paypalOrder = await request(container.app).get(`/paypal-sandbox/checkoutnow?token=${tokenOf(started.body.approvalUrl)}`);
    expect(paypalOrder.body.purchase_units[0].amount).toEqual({ currency_code: 'RUB', value: '22222.21' });

    const approved = await approveOnPaypal(started.body.approvalUrl);
    expect(approved.status).toBe(200);
    expect(approved.body.redirectUrl).toBe(`https://shop.example/paypal/return?token=${tokenOf(started.body.approvalUrl)}`);

    const captured = await buyer.post(`/payments/${started.body.id}/capture`);
    expect(captured.status).toBe(200);
    expect(captured.body).toMatchObject({ id: started.body.id, status: 'succeeded', approvalUrl: null });
    expect(captured.body.gatewayTransactionId).toBeTruthy();

    const paid = await buyer.get(`/orders/${order.id}`);
    expect(paid.body).toMatchObject({ status: 'paid', payments: [expect.objectContaining({ paymentId: started.body.id })] });

    const again = await buyer.post(`/payments/${started.body.id}/capture`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('payment_not_pending');
  });

  it('does not capture before the customer approved the payment at PayPal', async () => {
    const order = await placeOrder();
    const started = await startPaypal(order.id);
    const res = await buyer.post(`/payments/${started.body.id}/capture`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('payment_not_approved');
    expect((await buyer.get(`/payments/${started.body.id}`)).body.status).toBe('pending');
    expect(await orderStatus(order.id)).toBe('pending_payment');
  });

  it('keeps the order unpaid when PayPal declines, and allows paying by card afterwards', async () => {
    const order = await placeOrder();
    const started = await startPaypal(order.id);
    await approveOnPaypal(started.body.approvalUrl, 'declined@paypal.test');

    const res = await buyer.post(`/payments/${started.body.id}/capture`);
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe('payment_declined');
    expect((await buyer.get(`/payments/${started.body.id}`)).body).toMatchObject({ status: 'declined', failureReason: 'paypal_instrument_declined' });
    expect(await orderStatus(order.id)).toBe('pending_payment');

    const byCard = await buyer.post(`/orders/${order.id}/payment`, { method: 'card', ...VALID_CARD });
    expect(byCard.status).toBe(201);
    expect(byCard.body.method).toBe('card');
    expect(await orderStatus(order.id)).toBe('paid');
  });

  it('does not take money via PayPal if the order was cancelled meanwhile', async () => {
    const order = await placeOrder();
    const started = await startPaypal(order.id);
    await approveOnPaypal(started.body.approvalUrl);
    expect((await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' })).status).toBe(200);

    const res = await buyer.post(`/payments/${started.body.id}/capture`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('order_not_payable');
    expect((await buyer.get(`/payments/${started.body.id}`)).body.status).toBe('declined');

    const paypalOrder = await request(container.app).get(`/paypal-sandbox/checkoutnow?token=${tokenOf(started.body.approvalUrl)}`);
    expect(paypalOrder.body.status).toBe('APPROVED'); // деньги у PayPal не списаны
    expect(await orderStatus(order.id)).toBe('cancelled');
  });

  it('does not charge twice when the order was paid by card while PayPal was pending', async () => {
    const order = await placeOrder();
    const started = await startPaypal(order.id);
    await approveOnPaypal(started.body.approvalUrl);
    expect((await buyer.post(`/orders/${order.id}/payment`, VALID_CARD)).status).toBe(201);

    const res = await buyer.post(`/payments/${started.body.id}/capture`);
    expect(res.status).toBe(409);
    const paypalOrder = await request(container.app).get(`/paypal-sandbox/checkoutnow?token=${tokenOf(started.body.approvalUrl)}`);
    expect(paypalOrder.body.status).toBe('APPROVED');
  });

  it('captures only once when two captures race', async () => {
    const order = await placeOrder();
    const started = await startPaypal(order.id);
    await approveOnPaypal(started.body.approvalUrl);
    const results = await Promise.all([
      buyer.post(`/payments/${started.body.id}/capture`),
      buyer.post(`/payments/${started.body.id}/capture`),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await orderStatus(order.id)).toBe('paid');
  });

  it('refuses PayPal for paid orders, unknown methods and other customers', async () => {
    const order = await placeOrder();
    const stranger = await registerCustomer(container, 'stranger@example.com');

    expect((await buyer.post(`/orders/${order.id}/payment`, { method: 'bitcoin' })).status).toBe(400);
    expect((await startPaypal(order.id, stranger)).status).toBe(404);

    const started = await startPaypal(order.id);
    expect((await stranger.post(`/payments/${started.body.id}/capture`)).status).toBe(404);
    expect((await stranger.get(`/payments/${started.body.id}`)).status).toBe(404);
    expect((await admin.get(`/payments/${started.body.id}`)).status).toBe(200);

    await buyer.post(`/orders/${order.id}/payment`, VALID_CARD);
    const late = await startPaypal(order.id);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('order_not_payable');
  });
});
