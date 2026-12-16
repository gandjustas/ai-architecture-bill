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
  buyer = await registerCustomer(container, 'fx-buyer@example.com');
});

async function createProduct(body: Record<string, unknown>): Promise<string> {
  const res = await admin.post('/products', { stock: 5, ...body });
  expect(res.status).toBe(201);
  return res.body.id;
}

async function stock(productId: string): Promise<number> {
  return (await request(container.app).get(`/products/${productId}`)).body.stock;
}

describe('product currency', () => {
  it('defaults to RUB, accepts USD/EUR and rejects unknown currencies', async () => {
    const rub = await createProduct({ name: 'Самовар', priceKopecks: 500_000 });
    expect((await request(container.app).get(`/products/${rub}`)).body.currency).toBe('RUB');

    const usd = await admin.post('/products', { name: 'Kettle', priceKopecks: 4_999, currency: 'usd', stock: 1 });
    expect(usd.status).toBe(201);
    expect(usd.body).toMatchObject({ priceKopecks: 4_999, currency: 'USD' });

    const eur = await admin.post('/products', { name: 'Tasse', priceKopecks: 1_250, currency: 'EUR', stock: 1 });
    expect(eur.body.currency).toBe('EUR');

    const bad = await admin.post('/products', { name: 'Tea', priceKopecks: 100, currency: 'GBP', stock: 1 });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_currency');

    const patched = await admin.patch(`/products/${rub}`, { currency: 'EUR' });
    expect(patched.status).toBe(200);
    expect(patched.body.currency).toBe('EUR');
    expect((await admin.patch(`/products/${rub}`, { currency: 'BTC' })).status).toBe(400);
  });
});

describe('one currency per order', () => {
  it('refuses to put products in different currencies into one cart', async () => {
    const usd = await createProduct({ name: 'Kettle', priceKopecks: 4_999, currency: 'USD' });
    const eur = await createProduct({ name: 'Tasse', priceKopecks: 1_250, currency: 'EUR' });

    const first = await buyer.post('/cart/items', { productId: usd, quantity: 2 });
    expect(first.status).toBeLessThan(300);
    const mixed = await buyer.post('/cart/items', { productId: eur, quantity: 1 });
    expect(mixed.status).toBe(409);
    expect(mixed.body.error.code).toBe('mixed_currencies');

    const cart = (await buyer.get('/cart')).body;
    expect(cart).toMatchObject({ currency: 'USD', totalKopecks: 9_998, mixedCurrencies: false });
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0]).toMatchObject({ productId: usd, currency: 'USD' });
  });

  it('refuses checkout when a product currency changed after it was put into the cart', async () => {
    const a = await createProduct({ name: 'A', priceKopecks: 1_000, currency: 'USD' });
    const b = await createProduct({ name: 'B', priceKopecks: 2_000, currency: 'USD' });
    await buyer.post('/cart/items', { productId: a, quantity: 1 });
    await buyer.post('/cart/items', { productId: b, quantity: 2 });
    await admin.patch(`/products/${b}`, { currency: 'EUR' });

    const cart = (await buyer.get('/cart')).body;
    expect(cart).toMatchObject({ currency: null, totalKopecks: null, mixedCurrencies: true });

    const res = await buyer.post('/orders');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('mixed_currencies');
    expect(await stock(a)).toBe(5);
    expect(await stock(b)).toBe(5);
    expect((await buyer.get('/orders')).body).toEqual([]);
  });
});

describe('payment and refund in the order currency', () => {
  it('charges and refunds a card in USD', async () => {
    const productId = await createProduct({ name: 'Kettle', priceKopecks: 4_999, currency: 'USD' });
    await buyer.post('/cart/items', { productId, quantity: 2 });
    const order = (await buyer.post('/orders')).body;
    expect(order).toMatchObject({ currency: 'USD', totalKopecks: 9_998 });

    const payment = await buyer.post(`/orders/${order.id}/payment`, { method: 'card', ...VALID_CARD });
    expect(payment.status).toBe(201);
    expect(payment.body).toMatchObject({ amountKopecks: 9_998, currency: 'USD', status: 'succeeded' });

    const cancelled = await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' });
    expect(cancelled.status).toBe(200);
    const refunds = await container.db.query<{ currency: string; amount_kopecks: string }>(
      'SELECT currency, amount_kopecks FROM refunds WHERE payment_id = $1',
      [payment.body.id],
    );
    expect(refunds).toEqual([{ currency: 'USD', amount_kopecks: '9998' }]);
    expect(container.mailer.sent[0]!.body).toContain('Мы вернули 99,98 $ на банковскую карту');
  });

  it('sends the order currency to PayPal and refunds in it', async () => {
    const productId = await createProduct({ name: 'Tasse', priceKopecks: 1_250, currency: 'EUR' });
    await buyer.post('/cart/items', { productId, quantity: 3 });
    const order = (await buyer.post('/orders')).body;
    expect(order.currency).toBe('EUR');

    const started = await buyer.post(`/orders/${order.id}/payment`, { method: 'paypal' });
    expect(started.status).toBe(201);
    expect(started.body.currency).toBe('EUR');
    const token = new URL(started.body.approvalUrl).searchParams.get('token');
    const paypalOrder = (await request(container.app).get('/paypal-sandbox/checkoutnow').query({ token })).body;
    expect(paypalOrder.purchase_units[0].amount).toEqual({ currency_code: 'EUR', value: '37.50' });

    await request(container.app).post('/paypal-sandbox/checkoutnow/approve').send({ token, payerEmail: 'buyer@paypal.test' });
    const captured = await buyer.post(`/payments/${started.body.id}/capture`);
    expect(captured.status).toBe(200);
    expect(captured.body).toMatchObject({ status: 'succeeded', currency: 'EUR', amountKopecks: 3_750 });

    expect((await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' })).status).toBe(200);
    const refunds = await container.db.query<{ currency: string; method: string }>(
      'SELECT currency, method FROM refunds WHERE payment_id = $1',
      [started.body.id],
    );
    expect(refunds).toEqual([{ currency: 'EUR', method: 'paypal' }]);
    expect(container.mailer.sent[0]!.body).toContain('Мы вернули 37,50 € на счёт PayPal');
  });
});
