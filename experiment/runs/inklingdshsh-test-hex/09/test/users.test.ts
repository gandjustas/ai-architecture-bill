import { describe, expect, it } from 'vitest';
import { ConflictError, UnauthorizedError, ValidationError } from '../src/shared/errors.js';
import { buildHarness } from './helpers/harness.js';

describe('users context', () => {
  it('registers a buyer and never exposes the password hash', async () => {
    const h = buildHarness();
    const user = await h.registerUser.execute({ email: 'Alice@Example.com ', password: 'password123' });

    expect(user.email).toBe('alice@example.com');
    expect(user.role).toBe('buyer');
    expect(user.id).toBeTruthy();
    expect(user).not.toHaveProperty('passwordHash');

    const stored = await h.users.findByEmail('alice@example.com');
    expect(stored).not.toBeNull();
    expect(stored!.passwordHash).not.toBe('password123');
    expect(stored!.passwordHash).toMatch(/^scrypt\$/);
  });

  it('rejects duplicate emails', async () => {
    const h = buildHarness();
    await h.registerUser.execute({ email: 'a@example.com', password: 'password123' });
    await expect(h.registerUser.execute({ email: 'a@example.com', password: 'otherpass' }))
      .rejects.toThrow(ConflictError);
  });

  it('rejects invalid email and weak password', async () => {
    const h = buildHarness();
    await expect(h.registerUser.execute({ email: 'not-an-email', password: 'password123' }))
      .rejects.toThrow(ValidationError);
    await expect(h.registerUser.execute({ email: 'ok@example.com', password: 'short' }))
      .rejects.toThrow(ValidationError);
  });

  it('logs in and issues a verifiable token', async () => {
    const h = buildHarness();
    const user = await h.registerUser.execute({ email: 'b@example.com', password: 'password123' });
    const { token, user: loggedIn } = await h.loginUser.execute({ email: 'b@example.com', password: 'password123' });

    expect(loggedIn.id).toBe(user.id);
    expect(loggedIn.role).toBe('buyer');
    expect(loggedIn).not.toHaveProperty('passwordHash');

    const payload = h.tokens.verify(token);
    expect(payload).not.toBeNull();
    expect(payload!.userId).toBe(user.id);
    expect(payload!.role).toBe('buyer');
  });

  it('rejects wrong credentials with a uniform failure', async () => {
    const h = buildHarness();
    await h.registerUser.execute({ email: 'c@example.com', password: 'password123' });

    await expect(h.loginUser.execute({ email: 'c@example.com', password: 'wrong-password' }))
      .rejects.toThrow(UnauthorizedError);
    await expect(h.loginUser.execute({ email: 'nobody@example.com', password: 'password123' }))
      .rejects.toThrow(UnauthorizedError);
  });

  it('registers a user with an optional region, normalized and bounded', async () => {
    const h = buildHarness();

    // absent region → null
    const plain = await h.registerUser.execute({ email: 'plain@example.com', password: 'password123' });
    expect(plain.region).toBeNull();

    // present region → trimmed and stored
    const regional = await h.registerUser.execute({
      email: 'regional@example.com',
      password: 'password123',
      region: '  Moscow  ',
    });
    expect(regional.region).toBe('Moscow');

    const stored = await h.users.findByEmail('regional@example.com');
    expect(stored!.region).toBe('Moscow');

    // whitespace-only → treated as absent (null); oversized / non-string → rejected
    const blank = await h.registerUser.execute({ email: 'blank@example.com', password: 'password123', region: '   ' });
    expect(blank.region).toBeNull();
    await expect(h.registerUser.execute({ email: 'long@example.com', password: 'password123', region: 'x'.repeat(101) }))
      .rejects.toThrow(ValidationError);
    await expect(h.registerUser.execute({ email: 'bad@example.com', password: 'password123', region: 42 }))
      .rejects.toThrow(ValidationError);
  });

  it('issues tokens carrying the user region', async () => {
    const h = buildHarness();
    const user = await h.registerUser.execute({
      email: 'token-region@example.com',
      password: 'password123',
      region: 'SPb',
    });
    const { token } = await h.loginUser.execute({ email: 'token-region@example.com', password: 'password123' });
    const payload = h.tokens.verify(token);
    expect(payload).not.toBeNull();
    expect(payload!.region).toBe('SPb');
    expect(user.region).toBe('SPb');
  });
});
