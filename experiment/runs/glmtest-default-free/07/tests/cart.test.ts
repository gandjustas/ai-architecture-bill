import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { addToCart, app, createAdmin, createProduct, registerUser } from './helpers';

describe('cart', () => {
  it('requires authentication', async () => {
    const res = await request(app).get('/api/cart');
    expect(res.status).toBe(401);
  });

  it('starts empty for a new user', async () => {
    const user = await registerUser();
    const res = await request(app).get('/api/cart').set('Authorization', `Bearer ${user.token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], total: 0, totalsByCurrency: {} });
  });

  it('adds an item and computes totals in kopecks', async () => {
    const admin = await createAdmin();
    const user = await registerUser();
    const product = await createProduct(admin.token, { name: 'Mug', price: 35000, stock: 10 });

    const res = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ productId: product.id, quantity: 2 });

    expect(res.status).toBe(201);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      productId: product.id,
      name: 'Mug',
      price: 35000,
      quantity: 2,
      lineTotal: 70000,
    });
    expect(res.body.total).toBe(70000);
  });

  it('accumulates quantity when the same product is added twice', async () => {
    const admin = await createAdmin();
    const user = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });

    await addToCart(user.token, product.id, 1);
    const cart = await addToCart(user.token, product.id, 2);

    expect(cart.items).toHaveLength(1);
    expect(cart.items[0].quantity).toBe(3);
    expect(cart.total).toBe(30000);
  });

  it('rejects adding more units than are in stock', async () => {
    const admin = await createAdmin();
    const user = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 3 });

    await addToCart(user.token, product.id, 2);
    const res = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ productId: product.id, quantity: 2 });

    expect(res.status).toBe(409);
    // The cart must remain unchanged after the failed attempt.
    const cart = await request(app).get('/api/cart').set('Authorization', `Bearer ${user.token}`);
    expect(cart.body.items[0].quantity).toBe(2);
  });

  it('rejects an unknown product with 404', async () => {
    const user = await registerUser();
    const res = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ productId: 999999, quantity: 1 });

    expect(res.status).toBe(404);
  });

  it('rejects invalid quantities with 400', async () => {
    const admin = await createAdmin();
    const user = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });

    for (const quantity of [0, -1, 1.5, 'two']) {
      const body = { productId: product.id, quantity };
      const res = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('defaults quantity to 1 when it is omitted', async () => {
    const admin = await createAdmin();
    const user = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });

    const res = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ productId: product.id });

    expect(res.status).toBe(201);
    expect(res.body.items[0].quantity).toBe(1);
  });

  it('updates the quantity of an item', async () => {
    const admin = await createAdmin();
    const user = await registerUser();
    const product = await createProduct(admin.token, { price: 20000, stock: 10 });

    await addToCart(user.token, product.id, 1);
    const res = await request(app)
      .patch(`/api/cart/items/${product.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ quantity: 4 });

    expect(res.status).toBe(200);
    expect(res.body.items[0].quantity).toBe(4);
    expect(res.body.total).toBe(80000);
  });

  it('rejects setting a quantity above the stock', async () => {
    const admin = await createAdmin();
    const user = await registerUser();
    const product = await createProduct(admin.token, { price: 20000, stock: 2 });

    await addToCart(user.token, product.id, 1);
    const res = await request(app)
      .patch(`/api/cart/items/${product.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ quantity: 5 });

    expect(res.status).toBe(409);
  });

  it('removes an item from the cart', async () => {
    const admin = await createAdmin();
    const user = await registerUser();
    const productA = await createProduct(admin.token, { price: 10000, stock: 5 });
    const productB = await createProduct(admin.token, { price: 5000, stock: 5 });
    await addToCart(user.token, productA.id, 1);
    await addToCart(user.token, productB.id, 2);

    const res = await request(app)
      .delete(`/api/cart/items/${productA.id}`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(res.status).toBe(204);

    const cart = await request(app).get('/api/cart').set('Authorization', `Bearer ${user.token}`);
    expect(cart.body.items).toHaveLength(1);
    expect(cart.body.items[0].productId).toBe(productB.id);
  });

  it('returns 404 when removing an item that is not in the cart', async () => {
    const admin = await createAdmin();
    const user = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });

    const res = await request(app)
      .delete(`/api/cart/items/${product.id}`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(res.status).toBe(404);
  });

  it('clears the cart', async () => {
    const admin = await createAdmin();
    const user = await registerUser();
    const product = await createProduct(admin.token, { price: 10000, stock: 5 });
    await addToCart(user.token, product.id, 2);

    const res = await request(app).delete('/api/cart').set('Authorization', `Bearer ${user.token}`);
    expect(res.status).toBe(204);

    const cart = await request(app).get('/api/cart').set('Authorization', `Bearer ${user.token}`);
    expect(cart.body).toEqual({ items: [], total: 0, totalsByCurrency: {} });
  });

  it('keeps carts of different users independent', async () => {
    const admin = await createAdmin();
    const alice = await registerUser();
    const bob = await registerUser();
    const product = await createProduct(admin.token, { price: 15000, stock: 10 });

    await addToCart(alice.token, product.id, 3);

    const bobCart = await request(app).get('/api/cart').set('Authorization', `Bearer ${bob.token}`);
    expect(bobCart.body).toEqual({ items: [], total: 0, totalsByCurrency: {} });
  });
});
