import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestEnv } from './helpers/harness';

describe('shopping cart', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await TestEnv.start();
  });
  afterAll(() => env.stop());
  beforeEach(() => env.reset());

  it('starts empty', async () => {
    const customer = await env.registerCustomer();
    const cart = await env.call('GET', '/cart', { token: customer.token });
    expect(cart.status).toBe(200);
    expect(cart.body).toEqual({ items: [], currency: null, totalKopecks: 0 });
  });

  it('adds products and calculates line and cart totals in kopecks', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const pen = await env.createProduct(admin, { name: 'Pen', priceKopecks: 1999, stock: 100 });
    const book = await env.createProduct(admin, { name: 'Book', priceKopecks: 45050, stock: 5 });

    expect((await env.addToCart(customer, pen.id, 3)).status).toBe(201);
    const reply = await env.addToCart(customer, book.id, 1);
    expect(reply.status).toBe(201);
    expect(reply.body).toEqual({
      items: [
        {
          productId: pen.id,
          name: 'Pen',
          unitPriceKopecks: 1999,
          currency: 'RUB',
          quantity: 3,
          lineTotalKopecks: 5997,
        },
        {
          productId: book.id,
          name: 'Book',
          unitPriceKopecks: 45050,
          currency: 'RUB',
          quantity: 1,
          lineTotalKopecks: 45050,
        },
      ],
      currency: 'RUB',
      totalKopecks: 51047,
    });
  });

  it('merges repeated additions of the same product into one line', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const pen = await env.createProduct(admin, { stock: 100 });
    await env.addToCart(customer, pen.id, 2);
    await env.addToCart(customer, pen.id, 3);
    const cart = await env.call('GET', '/cart', { token: customer.token });
    expect(cart.body.items).toHaveLength(1);
    expect(cart.body.items[0].quantity).toBe(5);
  });

  it('changes the quantity of a line, removes a line and clears the cart', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const a = await env.createProduct(admin, { priceKopecks: 100 });
    const b = await env.createProduct(admin, { priceKopecks: 200 });
    await env.addToCart(customer, a.id, 1);
    await env.addToCart(customer, b.id, 1);

    const changed = await env.call('PUT', `/cart/items/${a.id}`, { token: customer.token, body: { quantity: 4 } });
    expect(changed.status).toBe(200);
    expect(changed.body.totalKopecks).toBe(600);

    const removed = await env.call('DELETE', `/cart/items/${a.id}`, { token: customer.token });
    expect(removed.status).toBe(200);
    expect(removed.body.items.map((i: { productId: string }) => i.productId)).toEqual([b.id]);

    expect((await env.call('DELETE', `/cart/items/${a.id}`, { token: customer.token })).status).toBe(404);
    expect(
      (await env.call('PUT', `/cart/items/${a.id}`, { token: customer.token, body: { quantity: 1 } })).status,
    ).toBe(404);

    expect((await env.call('DELETE', '/cart', { token: customer.token })).status).toBe(204);
    expect((await env.call('GET', '/cart', { token: customer.token })).body.items).toEqual([]);
  });

  it('does not reserve stock: adding to the cart leaves the catalog untouched', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const pen = await env.createProduct(admin, { stock: 5 });
    await env.addToCart(customer, pen.id, 5);
    expect(await env.stockOf(pen.id)).toBe(5);
  });

  it('keeps carts of different customers separate', async () => {
    const admin = await env.admin();
    const alice = await env.registerCustomer();
    const bob = await env.registerCustomer();
    const pen = await env.createProduct(admin);
    await env.addToCart(alice, pen.id, 2);
    expect((await env.call('GET', '/cart', { token: bob.token })).body.items).toEqual([]);
    expect((await env.call('GET', '/cart', { token: alice.token })).body.items).toHaveLength(1);
  });

  it('validates input', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const pen = await env.createProduct(admin);
    for (const quantity of [0, -1, 1.5, '2', null, 10_001]) {
      expect((await env.addToCart(customer, pen.id, quantity as number)).status).toBe(400);
    }
    expect((await env.addToCart(customer, '00000000-0000-4000-8000-000000000000', 1)).status).toBe(404);
    expect((await env.addToCart(customer, 'not-a-uuid', 1)).status).toBe(404);
    expect(
      (await env.call('POST', '/cart/items', { token: customer.token, body: { quantity: 1 } })).status,
    ).toBe(404);
  });

  it('is only for customers', async () => {
    const admin = await env.admin();
    expect((await env.call('GET', '/cart', { token: admin.token })).status).toBe(403);
    expect((await env.call('POST', '/orders', { token: admin.token })).status).toBe(403);
  });

  it('shows current catalog prices', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const pen = await env.createProduct(admin, { priceKopecks: 100 });
    await env.addToCart(customer, pen.id, 2);
    await env.call('PATCH', `/products/${pen.id}`, { token: admin.token, body: { priceKopecks: 300 } });
    expect((await env.call('GET', '/cart', { token: customer.token })).body.totalKopecks).toBe(600);
  });
});
