import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from './helpers';
import { login, registerUser, uniqueEmail } from './helpers';

describe('POST /api/auth/register', () => {
  it('registers a new customer and returns a token', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: uniqueEmail('reg'), password: 'secret123', region: 'moscow' });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('customer');
    expect(res.body.user.id).toBeGreaterThan(0);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).not.toHaveProperty('password');
    expect(res.body.user).not.toHaveProperty('passwordHash');
  });

  it('registers an admin when role admin is requested', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: uniqueEmail('admin'), password: 'secret123', role: 'admin', region: 'moscow' });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('admin');
  });

  it('rejects a duplicate email with 409', async () => {
    const email = uniqueEmail('dup');
    await request(app).post('/api/auth/register').send({ email, password: 'secret123', region: 'moscow' });
    const res = await request(app).post('/api/auth/register').send({ email, password: 'other123', region: 'moscow' });

    expect(res.status).toBe(409);
    expect(res.body.error).toBeTruthy();
  });

  it('rejects invalid payloads with 400', async () => {
    const badPayloads = [
      { email: 'not-an-email', password: 'secret123' },
      { email: uniqueEmail('nopass') },
      { email: uniqueEmail('short'), password: '123' },
      { email: uniqueEmail('badrole'), password: 'secret123', role: 'superuser', region: 'moscow' },
      { email: uniqueEmail('noregion'), password: 'secret123' },
    ];

    for (const payload of badPayloads) {
      const res = await request(app).post('/api/auth/register').send(payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
    }
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with valid credentials', async () => {
    const { email, password } = await registerUser();
    const res = await request(app).post('/api/auth/login').send({ email, password });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user.email).toBe(email);
    expect(res.body.user.role).toBe('customer');
  });

  it('rejects a wrong password with 401', async () => {
    const { email } = await registerUser();
    const res = await request(app).post('/api/auth/login').send({ email, password: 'wrong-password' });

    expect(res.status).toBe(401);
  });

  it('rejects an unknown email with 401', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ghost@example.com', password: 'whatever1' });

    expect(res.status).toBe(401);
  });
});

describe('GET /api/auth/me', () => {
  it('returns the authenticated user', async () => {
    const { token, user } = await registerUser();
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.user).toEqual(user);
  });

  it('works with a token from login', async () => {
    const { email, password } = await registerUser();
    const token = await login(email, password);
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(email);
  });

  it('rejects missing and invalid tokens with 401', async () => {
    const missing = await request(app).get('/api/auth/me');
    expect(missing.status).toBe(401);

    const invalid = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not-a-real-token');
    expect(invalid.status).toBe(401);
  });
});
