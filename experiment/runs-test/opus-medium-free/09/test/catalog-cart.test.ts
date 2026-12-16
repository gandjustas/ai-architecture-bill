import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { bearer, createProduct, loginAdmin, registerCustomer, setupTestApp } from './helpers';

const ctx = setupTestApp();

describe('catalog', () => {
  it('admin creates and updates products; anyone can browse', async () => {
    const admin = await loginAdmin(ctx);
    const p = await createProduct(ctx, admin.token, { name: 'Чайник', priceKopecks: 199_99, stock: 5 });
    expect(p).toMatchObject({ name: 'Чайник', priceKopecks: 19999, stock: 5 });

    const upd = await request(ctx.app)
      .patch(`/products/${p.id}`)
      .set(bearer(admin.token))
      .send({ priceKopecks: 25000, stock: 7 });
    expect(upd.status).toBe(200);
    expect(upd.body.product).toMatchObject({ priceKopecks: 25000, stock: 7, name: 'Чайник' });

    const list = await request(ctx.app).get('/products');
    expect(list.status).toBe(200);
    expect(list.body.products).toHaveLength(1);
    expect(list.body.products[0]).toMatchObject({ id: p.id, priceKopecks: 25000, stock: 7 });

    expect((await request(ctx.app).get('/products/999999')).status).toBe(404);
  });

  it('customers cannot manage products', async () => {
    const c = await registerCustomer(ctx);
    const res = await request(ctx.app).post('/products').set(bearer(c.token)).send({ name: 'X', priceKopecks: 1, stock: 1 });
    expect(res.status).toBe(403);
    expect((await request(ctx.app).post('/products').send({ name: 'X', priceKopecks: 1, stock: 1 })).status).toBe(401);
  });

  it('rejects non-integer prices (kopecks) and negative stock', async () => {
    const admin = await loginAdmin(ctx);
    const send = (body: object) => request(ctx.app).post('/products').set(bearer(admin.token)).send(body);
    expect((await send({ name: 'X', priceKopecks: 10.5, stock: 1 })).status).toBe(400);
    expect((await send({ name: 'X', priceKopecks: '100', stock: 1 })).status).toBe(400);
    expect((await send({ name: 'X', priceKopecks: -1, stock: 1 })).status).toBe(400);
    expect((await send({ name: 'X', priceKopecks: 100, stock: -1 })).status).toBe(400);
    expect((await send({ priceKopecks: 100, stock: 1 })).status).toBe(400);
  });
});

describe('cart', () => {
  it('adds, updates, removes items and computes totals in kopecks', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { name: 'A', priceKopecks: 1050, stock: 10 });
    const b = await createProduct(ctx, admin.token, { name: 'B', priceKopecks: 333, stock: 10 });
    const c = await registerCustomer(ctx);

    let res = await request(ctx.app).post('/cart/items').set(bearer(c.token)).send({ productId: a.id, quantity: 2 });
    expect(res.status).toBe(200);
    res = await request(ctx.app).post('/cart/items').set(bearer(c.token)).send({ productId: a.id, quantity: 1 });
    res = await request(ctx.app).post('/cart/items').set(bearer(c.token)).send({ productId: b.id });
    expect(res.body.items).toEqual([
      expect.objectContaining({ productId: a.id, quantity: 3, lineTotalKopecks: 3150 }),
      expect.objectContaining({ productId: b.id, quantity: 1, lineTotalKopecks: 333 }),
    ]);
    expect(res.body.totalKopecks).toBe(3483);

    res = await request(ctx.app).put(`/cart/items/${b.id}`).set(bearer(c.token)).send({ quantity: 4 });
    expect(res.body.totalKopecks).toBe(3150 + 4 * 333);

    res = await request(ctx.app).delete(`/cart/items/${a.id}`).set(bearer(c.token));
    expect(res.body.items).toHaveLength(1);

    res = await request(ctx.app).put(`/cart/items/${b.id}`).set(bearer(c.token)).send({ quantity: 0 });
    expect(res.body).toEqual({ items: [], currency: null, totalKopecks: 0 });
  });

  it('cart is private per user', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 10 });
    const c1 = await registerCustomer(ctx);
    const c2 = await registerCustomer(ctx);
    await request(ctx.app).post('/cart/items').set(bearer(c1.token)).send({ productId: a.id, quantity: 2 });
    const res = await request(ctx.app).get('/cart').set(bearer(c2.token));
    expect(res.body.items).toHaveLength(0);
  });

  it('rejects unknown products, bad quantities and exceeding stock', async () => {
    const admin = await loginAdmin(ctx);
    const a = await createProduct(ctx, admin.token, { priceKopecks: 100, stock: 2 });
    const c = await registerCustomer(ctx);
    const add = (body: object) => request(ctx.app).post('/cart/items').set(bearer(c.token)).send(body);
    expect((await add({ productId: 999999, quantity: 1 })).status).toBe(404);
    expect((await add({ productId: a.id, quantity: 0 })).status).toBe(400);
    expect((await add({ productId: a.id, quantity: 1.5 })).status).toBe(400);
    const over = await add({ productId: a.id, quantity: 3 });
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('insufficient_stock');
  });

  it('requires a customer account', async () => {
    const admin = await loginAdmin(ctx);
    expect((await request(ctx.app).get('/cart')).status).toBe(401);
    expect((await request(ctx.app).get('/cart').set(bearer(admin.token))).status).toBe(403);
  });
});
