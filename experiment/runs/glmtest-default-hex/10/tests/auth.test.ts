import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  api,
  startApp,
} from './helpers';

test('auth: registration, login and current user', async (t) => {
  const app = await startApp();
  t.after(() => app.close());

  await t.test('a customer can register and gets the customer role', async () => {
    const res = await api(app.baseUrl, '/auth/register', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'password123', region: 'msk' },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.user.email, 'alice@example.com');
    assert.equal(res.body.user.role, 'customer');
    assert.equal(res.body.user.passwordHash, undefined);
  });

  await t.test('registering the same email twice conflicts', async () => {
    const res = await api(app.baseUrl, '/auth/register', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'password456', region: 'msk' },
    });
    assert.equal(res.status, 409);
  });

  await t.test('registration validates email and password', async () => {
    const badEmail = await api(app.baseUrl, '/auth/register', {
      method: 'POST',
      body: { email: 'not-an-email', password: 'password123', region: 'msk' },
    });
    assert.equal(badEmail.status, 400);

    const shortPassword = await api(app.baseUrl, '/auth/register', {
      method: 'POST',
      body: { email: 'bob@example.com', password: 'short', region: 'msk' },
    });
    assert.equal(shortPassword.status, 400);

    const missing = await api(app.baseUrl, '/auth/register', { method: 'POST', body: {} });
    assert.equal(missing.status, 400);

    const badRegion = await api(app.baseUrl, '/auth/register', {
      method: 'POST',
      body: { email: 'carol@example.com', password: 'password123', region: 'paris' },
    });
    assert.equal(badRegion.status, 400);
  });

  await t.test('privileged roles cannot be self-registered', async () => {
    for (const role of ['manager', 'support', 'admin']) {
      const res = await api(app.baseUrl, '/auth/register', {
        method: 'POST',
        body: { email: `self-${role}@example.com`, password: 'password123', region: 'msk', role },
      });
      assert.equal(res.status, 403, `role ${role} must not be self-registrable`);
    }
  });

  await t.test('a registered user can log in and receive a token', async () => {
    const res = await api(app.baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'password123', region: 'msk' },
    });
    assert.equal(res.status, 200);
    assert.ok(typeof res.body.token === 'string' && res.body.token.length > 0);
    assert.equal(res.body.user.role, 'customer');
  });

  await t.test('login rejects wrong password and unknown user', async () => {
    const wrongPassword = await api(app.baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'wrong-password', region: 'msk' },
    });
    assert.equal(wrongPassword.status, 401);

    const unknownUser = await api(app.baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'nobody@example.com', password: 'password123', region: 'msk' },
    });
    assert.equal(unknownUser.status, 401);
  });

  await t.test('GET /auth/me returns the authenticated user', async () => {
    const login = await api(app.baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'password123', region: 'msk' },
    });
    const me = await api(app.baseUrl, '/auth/me', { token: login.body.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, 'alice@example.com');
    assert.equal(me.body.user.role, 'customer');
  });

  await t.test('GET /auth/me rejects missing and bogus tokens', async () => {
    const noToken = await api(app.baseUrl, '/auth/me');
    assert.equal(noToken.status, 401);

    const badToken = await api(app.baseUrl, '/auth/me', { token: 'garbage.token' });
    assert.equal(badToken.status, 401);
  });

  await t.test('the bootstrap admin account exists and can log in', async () => {
    const res = await api(app.baseUrl, '/auth/login', {
      method: 'POST',
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.role, 'admin');
  });
});
