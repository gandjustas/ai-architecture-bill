import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addToCart,
  bearer,
  newAdmin,
  newCustomer,
  newProduct,
  reset,
  setup,
} from './helpers.js';
import type { Ctx } from './helpers.js';

let ctx: Ctx;
let admin: Awaited<ReturnType<typeof newAdmin>>;
let alice: Awaited<ReturnType<typeof newCustomer>>;

beforeAll(async () => {
  ctx = await setup();
});
afterAll(() => ctx.pool.end());
beforeEach(async () => {
  await reset(ctx.pool);
  admin = await newAdmin(ctx);
  alice = await newCustomer(ctx);
});

describe('catalog', () => {
  it('admin creates products with price in kopecks and stock; catalog is public', async () => {
    const res = await ctx.api
      .post('/products')
      .set(bearer(admin.token))
      .send({ name: 'Mug', description: 'White', priceKopecks: 49900, stock: 7 });
    expect(res.status).toBe(201);
    expect(res.body.product).toMatchObject({ name: 'Mug', priceKopecks: 49900, stock: 7 });

    const list = await ctx.api.get('/products');
    expect(list.status).toBe(200);
    expect(list.body.products).toHaveLength(1);
    const one = await ctx.api.get(`/products/${res.body.product.id}`);
    expect(one.body.product.priceKopecks).toBe(49900);
  });

  it.each([
    [{ name: 'X', priceKopecks: 10.5, stock: 1 }],
    [{ name: 'X', priceKopecks: -1, stock: 1 }],
    [{ name: 'X', priceKopecks: '100', stock: 1 }],
    [{ name: 'X', priceKopecks: 100, stock: -1 }],
    [{ name: '', priceKopecks: 100, stock: 1 }],
    [{ name: 'X', priceKopecks: 100 }],
  ])('rejects invalid product %j', async (body) => {
    const res = await ctx.api.post('/products').set(bearer(admin.token)).send(body);
    expect(res.status).toBe(400);
  });

  it('admin updates price and stock', async () => {
    const p = await newProduct(ctx, admin.token, 1000, 5);
    const res = await ctx.api
      .patch(`/products/${p.id}`)
      .set(bearer(admin.token))
      .send({ priceKopecks: 1500, stock: 20 });
    expect(res.status).toBe(200);
    expect(res.body.product).toMatchObject({ priceKopecks: 1500, stock: 20 });
    const forbidden = await ctx.api
      .patch(`/products/${p.id}`)
      .set(bearer(alice.token))
      .send({ stock: 1000 });
    expect(forbidden.status).toBe(403);
  });

  it('deleted products disappear from the catalog and from carts', async () => {
    const p = await newProduct(ctx, admin.token);
    await addToCart(ctx, alice.token, p.id, 1);
    const del = await ctx.api.delete(`/products/${p.id}`).set(bearer(admin.token));
    expect(del.status).toBe(204);
    expect((await ctx.api.get('/products')).body.products).toHaveLength(0);
    expect((await ctx.api.get(`/products/${p.id}`)).status).toBe(404);
    const cart = await ctx.api.get('/cart').set(bearer(alice.token));
    expect(cart.body.items).toHaveLength(0);
    expect((await addToCart(ctx, alice.token, p.id, 1)).status).toBe(404);
  });

  it('returns 404 for unknown product and 400 for malformed id', async () => {
    expect((await ctx.api.get('/products/9999')).status).toBe(404);
    expect((await ctx.api.get('/products/abc')).status).toBe(400);
  });
});

describe('cart', () => {
  it('requires authentication', async () => {
    expect((await ctx.api.get('/cart')).status).toBe(401);
  });

  it('adds items, sums quantities and calculates totals in kopecks', async () => {
    const a = await newProduct(ctx, admin.token, 19999, 10, 'A');
    const b = await newProduct(ctx, admin.token, 5, 10, 'B');
    await addToCart(ctx, alice.token, a.id, 2);
    await addToCart(ctx, alice.token, a.id, 1);
    const res = await addToCart(ctx, alice.token, b.id, 3);
    expect(res.status).toBe(201);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items[0]).toMatchObject({ productId: a.id, quantity: 3, subtotalKopecks: 59997 });
    expect(res.body.totalKopecks).toBe(59997 + 15);
  });

  it('carts are private to each user', async () => {
    const p = await newProduct(ctx, admin.token);
    const bob = await newCustomer(ctx);
    await addToCart(ctx, alice.token, p.id, 2);
    const bobCart = await ctx.api.get('/cart').set(bearer(bob.token));
    expect(bobCart.body.items).toHaveLength(0);
  });

  it('sets exact quantity, removes with 0 and clears', async () => {
    const p = await newProduct(ctx, admin.token, 100, 10);
    const q = await newProduct(ctx, admin.token, 200, 10);
    await addToCart(ctx, alice.token, p.id, 5);
    await addToCart(ctx, alice.token, q.id, 1);
    const set = await ctx.api.put(`/cart/items/${p.id}`).set(bearer(alice.token)).send({ quantity: 2 });
    expect(set.body.items.find((i: { productId: number }) => i.productId === p.id).quantity).toBe(2);
    const rm = await ctx.api.put(`/cart/items/${p.id}`).set(bearer(alice.token)).send({ quantity: 0 });
    expect(rm.body.items).toHaveLength(1);
    const del = await ctx.api.delete(`/cart/items/${q.id}`).set(bearer(alice.token));
    expect(del.body.items).toHaveLength(0);
    await addToCart(ctx, alice.token, p.id, 1);
    const clear = await ctx.api.delete('/cart').set(bearer(alice.token));
    expect(clear.body.items).toHaveLength(0);
  });

  it('cannot put more than the stock into the cart', async () => {
    const p = await newProduct(ctx, admin.token, 100, 3);
    expect((await addToCart(ctx, alice.token, p.id, 4)).status).toBe(409);
    expect((await addToCart(ctx, alice.token, p.id, 2)).status).toBe(201);
    expect((await addToCart(ctx, alice.token, p.id, 2)).status).toBe(409);
    const put = await ctx.api.put(`/cart/items/${p.id}`).set(bearer(alice.token)).send({ quantity: 9 });
    expect(put.status).toBe(409);
  });

  it.each([[0], [-1], [1.5], ['2']])('rejects invalid quantity %j', async (quantity) => {
    const p = await newProduct(ctx, admin.token);
    const res = await ctx.api
      .post('/cart/items')
      .set(bearer(alice.token))
      .send({ productId: p.id, quantity });
    expect(res.status).toBe(400);
  });

  it('404 for unknown product', async () => {
    expect((await addToCart(ctx, alice.token, 4242, 1)).status).toBe(404);
  });
});
