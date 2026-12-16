import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerUser, setupTestApp, TestContext, truncateAll } from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setupTestApp();
});

afterAll(async () => {
  await ctx.db.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
});

describe('catalog', () => {
  it('admin creates a product with price in kopecks', async () => {
    const admin = await registerUser(ctx.app, 'admin@example.com', 'admin');
    const res = await request(ctx.app)
      .post('/api/products')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Keyboard', priceKopecks: 123456, stock: 10 })
      .expect(201);
    expect(res.body.product).toMatchObject({ name: 'Keyboard', priceKopecks: 123456, stock: 10 });
  });

  it('customer cannot create products', async () => {
    const customer = await registerUser(ctx.app, 'buyer@example.com');
    await request(ctx.app)
      .post('/api/products')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ name: 'Hack', priceKopecks: 1, stock: 1 })
      .expect(403);
  });

  it('anonymous cannot create products', async () => {
    await request(ctx.app)
      .post('/api/products')
      .send({ name: 'Hack', priceKopecks: 1, stock: 1 })
      .expect(401);
  });

  it('anyone can list products with price and stock', async () => {
    const admin = await registerUser(ctx.app, 'admin@example.com', 'admin');
    await request(ctx.app)
      .post('/api/products')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Mouse', priceKopecks: 99900, stock: 5 })
      .expect(201);

    const res = await request(ctx.app).get('/api/products').expect(200);
    expect(res.body.products).toHaveLength(1);
    expect(res.body.products[0]).toMatchObject({ name: 'Mouse', priceKopecks: 99900, stock: 5 });
  });

  it('validates product fields', async () => {
    const admin = await registerUser(ctx.app, 'admin@example.com', 'admin');
    const auth = { Authorization: `Bearer ${admin.token}` };
    const cases = [
      { name: '', priceKopecks: 100, stock: 1 },
      { name: 'X', priceKopecks: -1, stock: 1 },
      { name: 'X', priceKopecks: 10.5, stock: 1 },
      { name: 'X', priceKopecks: '100', stock: 1 },
      { name: 'X', priceKopecks: 100, stock: -1 },
      { name: 'X', priceKopecks: 100, stock: 1.5 },
    ];
    for (const body of cases) {
      await request(ctx.app).post('/api/products').set(auth).send(body).expect(400);
    }
  });
});
