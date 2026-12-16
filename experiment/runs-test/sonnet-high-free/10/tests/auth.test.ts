import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, newAdmin, newCustomer, reset, setup } from './helpers.js';
import type { Ctx } from './helpers.js';

let ctx: Ctx;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(() => ctx.pool.end());
beforeEach(() => reset(ctx.pool));

describe('registration and login', () => {
  it('registers a customer and returns a token that works', async () => {
    const res = await ctx.api
      .post('/auth/register')
      .send({ email: 'Alice@Example.com', password: 'secret-pass' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'alice@example.com', role: 'customer' });
    expect(res.body.user.password_hash).toBeUndefined();

    const me = await ctx.api.get('/auth/me').set(bearer(res.body.token));
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('alice@example.com');
  });

  it('does not let a user pick the admin role at registration', async () => {
    const res = await ctx.api
      .post('/auth/register')
      .send({ email: 'evil@example.com', password: 'secret-pass', role: 'admin' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('customer');
  });

  it('stores passwords hashed', async () => {
    await ctx.api.post('/auth/register').send({ email: 'h@example.com', password: 'secret-pass' });
    const { rows } = await ctx.pool.query('SELECT password_hash FROM users');
    expect(rows[0].password_hash).not.toContain('secret-pass');
  });

  it('rejects duplicate emails (case-insensitive) with 409', async () => {
    await ctx.api.post('/auth/register').send({ email: 'a@example.com', password: 'secret-pass' });
    const res = await ctx.api
      .post('/auth/register')
      .send({ email: 'A@example.com', password: 'secret-pass' });
    expect(res.status).toBe(409);
  });

  it.each([
    [{ email: 'not-an-email', password: 'secret-pass' }],
    [{ email: 'a@example.com', password: 'short' }],
    [{ email: 'a@example.com' }],
    [{}],
  ])('rejects invalid registration %j with 400', async (body) => {
    const res = await ctx.api.post('/auth/register').send(body);
    expect(res.status).toBe(400);
  });

  it('logs in with correct credentials and rejects wrong ones', async () => {
    await ctx.api.post('/auth/register').send({ email: 'a@example.com', password: 'secret-pass' });
    const ok = await ctx.api.post('/auth/login').send({ email: 'a@example.com', password: 'secret-pass' });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();

    const badPass = await ctx.api.post('/auth/login').send({ email: 'a@example.com', password: 'nope-nope' });
    expect(badPass.status).toBe(401);
    const noUser = await ctx.api.post('/auth/login').send({ email: 'x@example.com', password: 'secret-pass' });
    expect(noUser.status).toBe(401);
  });

  it('rejects missing, malformed and forged tokens', async () => {
    expect((await ctx.api.get('/auth/me')).status).toBe(401);
    expect((await ctx.api.get('/auth/me').set(bearer('garbage'))).status).toBe(401);
    const forged = (await import('jsonwebtoken')).default.sign({ role: 'admin' }, 'other-secret', {
      subject: '1',
    });
    expect((await ctx.api.get('/auth/me').set(bearer(forged))).status).toBe(401);
  });

  it('returns 400 for malformed JSON', async () => {
    const res = await ctx.api
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send('{bad json');
    expect(res.status).toBe(400);
  });

  it('admin accounts can log in and have the admin role', async () => {
    const admin = await newAdmin(ctx);
    const me = await ctx.api.get('/auth/me').set(bearer(admin.token));
    expect(me.body.user.role).toBe('admin');
  });
});

describe('roles', () => {
  it('customers cannot manage the catalog', async () => {
    const c = await newCustomer(ctx);
    const res = await ctx.api
      .post('/products')
      .set(bearer(c.token))
      .send({ name: 'X', priceKopecks: 100, stock: 1 });
    expect(res.status).toBe(403);
    const anon = await ctx.api.post('/products').send({ name: 'X', priceKopecks: 100, stock: 1 });
    expect(anon.status).toBe(401);
  });
});
