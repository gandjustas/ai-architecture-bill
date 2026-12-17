import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  registerAndLogin,
  setupTestEnv,
  teardownTestEnv,
  TestEnv,
  uniqueEmail,
} from './helpers';

describe('users context: registration and login', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await teardownTestEnv(env);
  });

  it('registers a buyer and exposes no password hash', async () => {
    const email = uniqueEmail('buyer');
    const res = await env
      .api()
      .post('/api/auth/register')
      .send({ email, password: 'password123' });

    expect(res.status).toBe(201);
    expect(res.body.email).toBe(email);
    expect(res.body.role).toBe('buyer');
    expect(res.body.passwordHash).toBeUndefined();
    expect(res.body.id).toBeTruthy();
  });

  it('registers an administrator when role=admin is requested', async () => {
    const email = uniqueEmail('admin');
    const res = await env
      .api()
      .post('/api/auth/register')
      .send({ email, password: 'password123', role: 'admin' });

    expect(res.status).toBe(201);
    expect(res.body.role).toBe('admin');
  });

  it('rejects a duplicate email with 409', async () => {
    const email = uniqueEmail('dup');
    const first = await env.api().post('/api/auth/register').send({ email, password: 'password123' });
    expect(first.status).toBe(201);

    const second = await env.api().post('/api/auth/register').send({ email, password: 'password123' });
    expect(second.status).toBe(409);
  });

  it('rejects a short password with 400', async () => {
    const res = await env
      .api()
      .post('/api/auth/register')
      .send({ email: uniqueEmail('weak'), password: 'short' });
    expect(res.status).toBe(400);
  });

  it('logs in and returns a usable token', async () => {
    const email = uniqueEmail('login');
    await env.api().post('/api/auth/register').send({ email, password: 'password123' });

    const res = await env.api().post('/api/auth/login').send({ email, password: 'password123' });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.email).toBe(email);
  });

  it('rejects a wrong password with 401', async () => {
    const email = uniqueEmail('wrong');
    await env.api().post('/api/auth/register').send({ email, password: 'password123' });

    const res = await env.api().post('/api/auth/login').send({ email, password: 'bad-password' });
    expect(res.status).toBe(401);
  });

  it('protects API endpoints: no token -> 401, invalid token -> 401', async () => {
    const noToken = await env.api().get('/api/products');
    expect(noToken.status).toBe(401);

    const badToken = await env.api().get('/api/products').set(auth('not-a-jwt'));
    expect(badToken.status).toBe(401);
  });

  it('allows accessing protected endpoints with a valid token', async () => {
    const user = await registerAndLogin(env, uniqueEmail('valid'));
    const res = await env.api().get('/api/products').set(auth(user.token));
    expect(res.status).toBe(200);
  });
});