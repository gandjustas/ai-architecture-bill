import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Container } from '../../src/bootstrap/container';
import { ADMIN, type Client, login, registerCustomer, resetData, startTestApp, VALID_CARD } from './helpers';

let container: Container;
let admin: Client;
let buyer: Client;

beforeAll(async () => {
  container = await startTestApp();
});

afterAll(async () => {
  await container.close();
});

beforeEach(async () => {
  await resetData(container);
  admin = await login(container, ADMIN.email, ADMIN.password);
  buyer = await registerCustomer(container, 'discount-buyer@example.com');
});

async function product(priceKopecks: number, currency = 'RUB'): Promise<string> {
  const res = await admin.post('/products', { name: `Товар ${priceKopecks}`, priceKopecks, currency, stock: 10 });
  expect(res.status).toBe(201);
  return res.body.id;
}

async function checkout(productId: string, quantity: number, promoCode?: string) {
  await buyer.post('/cart/items', { productId, quantity });
  return buyer.post('/orders', promoCode === undefined ? {} : { promoCode });
}

async function stock(productId: string): Promise<number> {
  return (await request(container.app).get(`/products/${productId}`)).body.stock;
}

describe('order discounts', () => {
  it('gives no discount for exactly 5000 RUB and 10% above it', async () => {
    const p = await product(250_000);
    const exact = await checkout(p, 2);
    expect(exact.body).toMatchObject({ subtotalKopecks: 500_000, discount: null, totalKopecks: 500_000 });

    const above = await checkout(p, 3);
    expect(above.body).toMatchObject({
      subtotalKopecks: 750_000,
      discount: { kind: 'large_order', percent: 10, amountKopecks: 75_000, promoCode: null },
      totalKopecks: 675_000,
    });
  });

  it('applies promo code SALE20 entered at checkout', async () => {
    const p = await product(30_000);
    const res = await checkout(p, 2, ' sale20 ');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      subtotalKopecks: 60_000,
      discount: { kind: 'promo_code', percent: 20, amountKopecks: 12_000, promoCode: 'SALE20' },
      totalKopecks: 48_000,
    });
    expect((await buyer.get(`/orders/${res.body.id}`)).body.totalKopecks).toBe(48_000);
  });

  it('does not stack the large-order discount and the promo code', async () => {
    const p = await product(1_000_000);
    const res = await checkout(p, 1, 'SALE20');
    expect(res.body).toMatchObject({ discount: { kind: 'promo_code', amountKopecks: 200_000 }, totalKopecks: 800_000 });
  });

  it('rejects an unknown promo code without touching cart or stock', async () => {
    const p = await product(30_000);
    const res = await checkout(p, 2, 'FREE100');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_promo_code');
    expect(await stock(p)).toBe(10);
    expect((await buyer.get('/cart')).body.items).toHaveLength(1);
    expect((await buyer.get('/orders')).body).toEqual([]);
  });

  it('charges and refunds the discounted amount', async () => {
    const p = await product(450_000);
    const order = (await checkout(p, 2, 'SALE20')).body; // 9000 ₽ − 20% = 7200 ₽
    expect(order.totalKopecks).toBe(720_000);

    const payment = await buyer.post(`/orders/${order.id}/payment`, { method: 'card', ...VALID_CARD });
    expect(payment.status).toBe(201);
    expect(payment.body.amountKopecks).toBe(720_000);

    expect((await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' })).status).toBe(200);
    const refunds = await container.db.query<{ amount_kopecks: string }>('SELECT amount_kopecks FROM refunds');
    expect(refunds).toEqual([{ amount_kopecks: '720000' }]);
    const mail = container.mailer.sent[0]!.body;
    expect(mail).toContain('на сумму 7 200,00 ₽');
    expect(mail).toContain('Мы вернули 7 200,00 ₽ на банковскую карту');
  });

  it('sends the discounted amount to PayPal', async () => {
    const p = await product(6_000, 'EUR');
    const order = (await checkout(p, 2)).body; // 120 € > 100 € — скидка 10%
    expect(order).toMatchObject({ currency: 'EUR', subtotalKopecks: 12_000, totalKopecks: 10_800 });

    const started = await buyer.post(`/orders/${order.id}/payment`, { method: 'paypal' });
    expect(started.body.amountKopecks).toBe(10_800);
    const token = new URL(started.body.approvalUrl).searchParams.get('token');
    const paypalOrder = (await request(container.app).get('/paypal-sandbox/checkoutnow').query({ token })).body;
    expect(paypalOrder.purchase_units[0].amount).toEqual({ currency_code: 'EUR', value: '108.00' });
  });

  it('checks the minimum payment against the discounted amount', async () => {
    const p = await product(11_000); // 110 ₽
    const discounted = (await checkout(p, 1, 'SALE20')).body; // 88 ₽ < 100 ₽
    expect(discounted.totalKopecks).toBe(8_800);
    const refused = await buyer.post(`/orders/${discounted.id}/payment`, { method: 'card', ...VALID_CARD });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: 'order_amount_below_minimum', details: { amountKopecks: 8_800 } });

    const full = (await checkout(p, 1)).body; // без промокода — 110 ₽
    expect((await buyer.post(`/orders/${full.id}/payment`, { method: 'card', ...VALID_CARD })).status).toBe(201);
  });
});
