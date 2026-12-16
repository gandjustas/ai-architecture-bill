import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestEnv } from './helpers/harness';

describe('product catalog', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await TestEnv.start();
  });
  afterAll(() => env.stop());
  beforeEach(() => env.reset());

  it('lets an administrator create a product with price in kopecks and stock', async () => {
    const admin = await env.admin();
    const reply = await env.call('POST', '/products', {
      token: admin.token,
      body: { name: 'Kettle', description: 'Electric', priceKopecks: 129990, stock: 7 },
    });
    expect(reply.status).toBe(201);
    expect(reply.body).toEqual({
      id: expect.any(String),
      name: 'Kettle',
      description: 'Electric',
      priceKopecks: 129990,
      currency: 'RUB',
      stock: 7,
    });
  });

  it('forbids customers and anonymous users from creating or changing products', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const product = await env.createProduct(admin);

    const body = { name: 'X', priceKopecks: 100, stock: 1 };
    expect((await env.call('POST', '/products', { token: customer.token, body })).status).toBe(403);
    expect((await env.call('POST', '/products', { body })).status).toBe(401);
    expect(
      (await env.call('PATCH', `/products/${product.id}`, { token: customer.token, body: { stock: 99 } }))
        .status,
    ).toBe(403);
    expect(await env.stockOf(product.id)).toBe(product.stock);
  });

  it.each([
    ['fractional price', { name: 'X', priceKopecks: 10.5, stock: 1 }],
    ['zero price', { name: 'X', priceKopecks: 0, stock: 1 }],
    ['negative price', { name: 'X', priceKopecks: -5, stock: 1 }],
    ['string price', { name: 'X', priceKopecks: '100', stock: 1 }],
    ['negative stock', { name: 'X', priceKopecks: 100, stock: -1 }],
    ['fractional stock', { name: 'X', priceKopecks: 100, stock: 1.5 }],
    ['missing name', { priceKopecks: 100, stock: 1 }],
    ['blank name', { name: '   ', priceKopecks: 100, stock: 1 }],
  ])('rejects invalid product data: %s', async (_name, body) => {
    const admin = await env.admin();
    const reply = await env.call('POST', '/products', { token: admin.token, body });
    expect(reply.status).toBe(400);
  });

  it('shows the catalog to anyone, including price and remaining stock', async () => {
    const admin = await env.admin();
    const a = await env.createProduct(admin, { name: 'A', priceKopecks: 100, stock: 3 });
    await env.createProduct(admin, { name: 'B', priceKopecks: 250, stock: 0 });

    const list = await env.call('GET', '/products');
    expect(list.status).toBe(200);
    expect(list.body.map((p: { name: string }) => p.name)).toEqual(['A', 'B']);
    expect(list.body[1]).toMatchObject({ priceKopecks: 250, stock: 0 });

    const one = await env.call('GET', `/products/${a.id}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ name: 'A', priceKopecks: 100, stock: 3 });
  });

  it('returns 404 for unknown or malformed product ids', async () => {
    expect((await env.call('GET', '/products/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await env.call('GET', '/products/not-a-uuid')).status).toBe(404);
  });

  it('lets an administrator update price and stock', async () => {
    const admin = await env.admin();
    const product = await env.createProduct(admin, { priceKopecks: 100, stock: 1 });
    const reply = await env.call('PATCH', `/products/${product.id}`, {
      token: admin.token,
      body: { priceKopecks: 150, stock: 40 },
    });
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ id: product.id, priceKopecks: 150, stock: 40, name: product.name });
    expect((await env.call('PATCH', `/products/${product.id}`, { token: admin.token, body: {} })).status).toBe(
      400,
    );
    expect(
      (await env.call('PATCH', `/products/${product.id}`, { token: admin.token, body: { stock: -1 } })).status,
    ).toBe(400);
    expect(
      (
        await env.call('PATCH', '/products/00000000-0000-4000-8000-000000000000', {
          token: admin.token,
          body: { stock: 1 },
        })
      ).status,
    ).toBe(404);
  });
});
