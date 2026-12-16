import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestEnv } from './helpers/harness';

describe('registration and login', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await TestEnv.start();
  });
  afterAll(() => env.stop());
  beforeEach(() => env.reset());

  it('registers a customer without exposing the password', async () => {
    const reply = await env.call('POST', '/auth/register', {
      body: { email: 'Alice@Example.com', password: 'secret-pass-1' },
    });
    expect(reply.status).toBe(201);
    expect(reply.body).toEqual({ id: expect.any(String), email: 'alice@example.com', role: 'customer', region: null });
  });

  it('stores only a hash of the password', async () => {
    await env.call('POST', '/auth/register', { body: { email: 'a@example.com', password: 'secret-pass-1' } });
    const { rows } = await env.application.pool.query('SELECT password_hash FROM users');
    expect(rows[0].password_hash).not.toContain('secret-pass-1');
  });

  it('ignores an attempt to register as administrator', async () => {
    const reply = await env.call('POST', '/auth/register', {
      body: { email: 'evil@example.com', password: 'secret-pass-1', role: 'admin' },
    });
    expect(reply.status).toBe(201);
    expect(reply.body.role).toBe('customer');
  });

  it('rejects a duplicate email (case-insensitively)', async () => {
    await env.call('POST', '/auth/register', { body: { email: 'a@example.com', password: 'secret-pass-1' } });
    const reply = await env.call('POST', '/auth/register', {
      body: { email: 'A@EXAMPLE.COM', password: 'another-pass-2' },
    });
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('email_taken');
  });

  it.each([
    ['bad email', { email: 'not-an-email', password: 'secret-pass-1' }],
    ['missing email', { password: 'secret-pass-1' }],
    ['short password', { email: 'a@example.com', password: 'short' }],
    ['missing password', { email: 'a@example.com' }],
    ['non-string password', { email: 'a@example.com', password: 12345678 }],
  ])('rejects invalid registration data: %s', async (_name, body) => {
    const reply = await env.call('POST', '/auth/register', { body });
    expect(reply.status).toBe(400);
  });

  it('logs in with correct credentials and returns a usable token', async () => {
    await env.call('POST', '/auth/register', { body: { email: 'a@example.com', password: 'secret-pass-1' } });
    const login = await env.call('POST', '/auth/login', {
      body: { email: 'a@example.com', password: 'secret-pass-1' },
    });
    expect(login.status).toBe(200);
    expect(login.body.token).toEqual(expect.any(String));
    expect(login.body.user).toMatchObject({ email: 'a@example.com', role: 'customer' });

    const cart = await env.call('GET', '/cart', { token: login.body.token });
    expect(cart.status).toBe(200);
  });

  it('rejects a wrong password and an unknown user with the same error', async () => {
    await env.call('POST', '/auth/register', { body: { email: 'a@example.com', password: 'secret-pass-1' } });
    const wrong = await env.call('POST', '/auth/login', {
      body: { email: 'a@example.com', password: 'wrong-password' },
    });
    const unknown = await env.call('POST', '/auth/login', {
      body: { email: 'nobody@example.com', password: 'secret-pass-1' },
    });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('requires a valid token on protected endpoints', async () => {
    expect((await env.call('GET', '/cart')).status).toBe(401);
    expect((await env.call('GET', '/orders', { token: 'garbage' })).status).toBe(401);
    const customer = await env.registerCustomer();
    const tampered = customer.token.slice(0, -2) + (customer.token.endsWith('AA') ? 'BB' : 'AA');
    expect((await env.call('GET', '/orders', { token: tampered })).status).toBe(401);
  });

  it('rejects malformed JSON with 400', async () => {
    const response = await fetch(env.baseUrl + '/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    expect(response.status).toBe(400);
  });

  it('provisions an administrator who can log in with the admin role', async () => {
    const admin = await env.admin();
    const login = await env.call('POST', '/auth/login', {
      body: { email: admin.email, password: 'admin-password-1' },
    });
    expect(login.body.user.role).toBe('admin');
  });
});
