import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, createAdmin, createProduct, getProduct, registerUser } from './helpers';

describe('catalog: POST /api/products', () => {
  it('creates a product with price in kopecks', async () => {
    const admin = await createAdmin();
    const res = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Coffee 250g', price: 149900, stock: 20 });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Coffee 250g', price: 149900, stock: 20 });
    expect(res.body.id).toBeGreaterThan(0);
  });

  it('forbids creation for customers', async () => {
    const customer = await registerUser();
    const res = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ name: 'Sneaky product', price: 100, stock: 1 });

    expect(res.status).toBe(403);
  });

  it('requires authentication', async () => {
    const res = await request(app).post('/api/products').send({ name: 'Guest product', price: 100, stock: 1 });
    expect(res.status).toBe(401);
  });

  it('validates the payload', async () => {
    const admin = await createAdmin();
    const badPayloads = [
      { name: '', price: 100, stock: 1 },
      { name: 'No price', stock: 1 },
      { name: 'Zero price', price: 0, stock: 1 },
      { name: 'Negative price', price: -5, stock: 1 },
      { name: 'Fractional price', price: 10.5, stock: 1 },
      { name: 'Price as string', price: '100', stock: 1 },
      { name: 'Negative stock', price: 100, stock: -1 },
      { name: 'Fractional stock', price: 100, stock: 1.5 },
    ];

    for (const payload of badPayloads) {
      const res = await request(app)
        .post('/api/products')
        .set('Authorization', `Bearer ${admin.token}`)
        .send(payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
    }
  });

  it('defaults stock to 0', async () => {
    const admin = await createAdmin();
    const product = await createProduct(admin.token, { name: 'Out of stock item', price: 500 });
    expect(product.stock).toBe(0);
  });
});

describe('catalog: GET /api/products', () => {
  it('lists products publicly without authentication', async () => {
    const admin = await createAdmin();
    const created = await createProduct(admin.token, { name: 'Public tea', price: 25000, stock: 3 });

    const res = await request(app).get('/api/products');
    expect(res.status).toBe(200);
    const found = res.body.find((p: { id: number }) => p.id === created.id);
    expect(found).toMatchObject({ name: 'Public tea', price: 25000, stock: 3 });
  });

  it('fetches a single product by id', async () => {
    const admin = await createAdmin();
    const created = await createProduct(admin.token, { name: 'Single item', price: 9900, stock: 7 });

    const res = await request(app).get(`/api/products/${created.id}`);
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Single item');
  });

  it('returns 404 for an unknown product', async () => {
    const res = await request(app).get('/api/products/999999');
    expect(res.status).toBe(404);
  });
});

describe('catalog: PATCH /api/products/:id', () => {
  it('updates price, stock and name', async () => {
    const admin = await createAdmin();
    const product = await createProduct(admin.token, { name: 'Keyboard', price: 250000, stock: 5 });

    const res = await request(app)
      .patch(`/api/products/${product.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ price: 199000, stock: 12 });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Keyboard', price: 199000, stock: 12 });
  });

  it('forbids updates for customers', async () => {
    const admin = await createAdmin();
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 1000, stock: 1 });

    const res = await request(app)
      .patch(`/api/products/${product.id}`)
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ stock: 100 });

    expect(res.status).toBe(403);
    expect(await getProduct(product.id)).toMatchObject({ stock: 1 });
  });

  it('returns 404 when updating an unknown product', async () => {
    const admin = await createAdmin();
    const res = await request(app)
      .patch('/api/products/999999')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ price: 1000 });

    expect(res.status).toBe(404);
  });
});
