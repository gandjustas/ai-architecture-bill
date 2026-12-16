import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { bearer, loginAdmin, registerCustomer, setupTestApp } from './helpers';

const ctx = setupTestApp();

describe('auth', () => {
  it('registers a customer and returns a token', async () => {
    const res = await request(ctx.app).post('/auth/register').send({ email: 'Alice@Example.com', password: 'password123' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'alice@example.com', role: 'customer' });
    expect(typeof res.body.token).toBe('string');

    const me = await request(ctx.app).get('/auth/me').set(bearer(res.body.token));
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ email: 'alice@example.com', role: 'customer' });
  });

  it('ignores a role passed at registration (cannot self-register as admin)', async () => {
    const res = await request(ctx.app)
      .post('/auth/register')
      .send({ email: 'sneaky@example.com', password: 'password123', role: 'admin' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('customer');
  });

  it('rejects duplicate email', async () => {
    await registerCustomer(ctx, 'dup@example.com');
    const res = await request(ctx.app).post('/auth/register').send({ email: 'DUP@example.com', password: 'password123' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('email_taken');
  });

  it('validates registration input', async () => {
    expect((await request(ctx.app).post('/auth/register').send({ email: 'bad', password: 'password123' })).status).toBe(400);
    expect((await request(ctx.app).post('/auth/register').send({ email: 'a@b.co', password: 'short' })).status).toBe(400);
    expect((await request(ctx.app).post('/auth/register').send({})).status).toBe(400);
  });

  it('logs in with correct credentials and rejects wrong ones', async () => {
    await registerCustomer(ctx, 'bob@example.com');
    const ok = await request(ctx.app).post('/auth/login').send({ email: 'bob@example.com', password: 'password123' });
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe('customer');

    const bad = await request(ctx.app).post('/auth/login').send({ email: 'bob@example.com', password: 'wrongpass1' });
    expect(bad.status).toBe(401);
    const missing = await request(ctx.app).post('/auth/login').send({ email: 'nobody@example.com', password: 'password123' });
    expect(missing.status).toBe(401);
  });

  it('admin logs in with admin role', async () => {
    const admin = await loginAdmin(ctx);
    const me = await request(ctx.app).get('/auth/me').set(bearer(admin.token));
    expect(me.body.user.role).toBe('admin');
  });

  it('rejects missing or invalid tokens', async () => {
    expect((await request(ctx.app).get('/auth/me')).status).toBe(401);
    expect((await request(ctx.app).get('/auth/me').set(bearer('garbage'))).status).toBe(401);
    expect((await request(ctx.app).get('/orders')).status).toBe(401);
  });
});
