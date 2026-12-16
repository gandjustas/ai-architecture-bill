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
  buyer = await registerCustomer(container, 'min-buyer@example.com');
});

async function placeOrder(priceKopecks: number, currency: string, quantity = 1): Promise<{ id: string; productId: string }> {
  const product = await admin.post('/products', { name: `Товар ${priceKopecks} ${currency}`, priceKopecks, currency, stock: 10 });
  expect(product.status).toBe(201);
  await buyer.post('/cart/items', { productId: product.body.id, quantity });
  const order = await buyer.post('/orders');
  expect(order.status).toBe(201); // оформить заказ на малую сумму можно — нельзя только оплатить
  return { id: order.body.id, productId: product.body.id };
}

async function payments(): Promise<unknown[]> {
  return container.db.query('SELECT id FROM payments');
}

describe('minimum payment amount', () => {
  it('refuses to pay by card an order below 100 RUB; nothing is charged', async () => {
    const order = await placeOrder(9_999, 'RUB');
    const res = await buyer.post(`/orders/${order.id}/payment`, { method: 'card', ...VALID_CARD });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'order_amount_below_minimum',
      details: { amountKopecks: 9_999, currency: 'RUB', minimumKopecks: 10_000 },
    });
    expect(await payments()).toEqual([]);
    expect((await buyer.get(`/orders/${order.id}`)).body.status).toBe('pending_payment');

    // Покупатель может отменить такой заказ — остатки вернутся.
    expect((await buyer.post(`/orders/${order.id}/cancel`, { reason: 'Передумал' })).status).toBe(200);
    expect((await request(container.app).get(`/products/${order.productId}`)).body.stock).toBe(10);
  });

  it('accepts exactly 100 RUB', async () => {
    const order = await placeOrder(5_000, 'RUB', 2);
    const res = await buyer.post(`/orders/${order.id}/payment`, { method: 'card', ...VALID_CARD });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'succeeded', amountKopecks: 10_000, currency: 'RUB' });
  });

  it('applies 2 USD to dollar orders and does not start a PayPal payment below it', async () => {
    const small = await placeOrder(199, 'USD');
    const refused = await buyer.post(`/orders/${small.id}/payment`, { method: 'paypal' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.details).toMatchObject({ currency: 'USD', minimumKopecks: 200 });
    expect(await payments()).toEqual([]);

    await buyer.post(`/orders/${small.id}/cancel`, { reason: 'Передумал' });
    const enough = await placeOrder(200, 'USD');
    const started = await buyer.post(`/orders/${enough.id}/payment`, { method: 'paypal' });
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ status: 'pending', amountKopecks: 200, currency: 'USD' });
  });

  it('applies 2 EUR to euro orders', async () => {
    const small = await placeOrder(150, 'EUR');
    expect((await buyer.post(`/orders/${small.id}/payment`, { method: 'card', ...VALID_CARD })).status).toBe(409);

    await buyer.post(`/orders/${small.id}/cancel`, { reason: 'Передумал' });
    const enough = await placeOrder(100, 'EUR', 2);
    const paid = await buyer.post(`/orders/${enough.id}/payment`, { method: 'card', ...VALID_CARD });
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ amountKopecks: 200, currency: 'EUR' });
  });
});
