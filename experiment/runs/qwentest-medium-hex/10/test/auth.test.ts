import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupTestApp, TestContext, truncateAll } from './helpers';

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

describe('registration and login', () => {
  it('registers a customer and returns a working token', async () => {
    const res = await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'buyer@example.com', password: 'password123' })
      .expect(201);

    expect(res.body.user).toMatchObject({ email: 'buyer@example.com', role: 'customer' });
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(typeof res.body.token).toBe('string');

    await request(ctx.app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${res.body.token}`)
      .expect(200);
  });

  it('registers an admin', async () => {
    const res = await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'admin@example.com', password: 'password123', role: 'admin', region: 'RU-MOW' })
      .expect(201);
    expect(res.body.user.role).toBe('admin');
  });

  it('rejects duplicate email', async () => {
    const body = { email: 'dup@example.com', password: 'password123' };
    await request(ctx.app).post('/api/auth/register').send(body).expect(201);
    await request(ctx.app).post('/api/auth/register').send(body).expect(409);
  });

  it('validates email, password and role', async () => {
    await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'not-an-email', password: 'password123' })
      .expect(400);
    await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'a@b.co', password: 'short' })
      .expect(400);
    await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'a@b.co', password: 'password123', role: 'superuser' })
      .expect(400);
  });

  it('logs in with correct credentials', async () => {
    await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'login@example.com', password: 'password123' })
      .expect(201);
    const res = await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'login@example.com', password: 'password123' })
      .expect(200);
    expect(res.body.user.email).toBe('login@example.com');
    await request(ctx.app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${res.body.token}`)
      .expect(200);
  });

  it('rejects wrong password and unknown email', async () => {
    await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'login@example.com', password: 'password123' })
      .expect(201);
    await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'login@example.com', password: 'wrong-password' })
      .expect(401);
    await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: 'password123' })
      .expect(401);
  });

  it('rejects missing and malformed tokens', async () => {
    await request(ctx.app).get('/api/cart').expect(401);
    await request(ctx.app)
      .get('/api/cart')
      .set('Authorization', 'Bearer garbage.token')
      .expect(401);
  });
});
