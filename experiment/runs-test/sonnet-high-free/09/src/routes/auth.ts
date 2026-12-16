import { Router } from 'express';
import type { Pool } from 'pg';
import { authenticate, verifyPassword } from '../auth.js';
import type { TokenService } from '../auth.js';
import { badRequest, notFound, unauthorized } from '../errors.js';
import { parseRegion } from '../region.js';
import { createUser, normalizeEmail, publicUser } from '../users.js';
import type { UserRow } from '../users.js';
import { asObject, requireString } from '../validation.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function authRouter(pool: Pool, tokens: TokenService): Router {
  const r = Router();

  r.post('/register', async (req, res) => {
    const body = asObject(req.body);
    const email = normalizeEmail(requireString(body, 'email', { max: 254 }));
    if (!EMAIL_RE.test(email)) throw badRequest('Invalid email');
    const password = requireString(body, 'password', { min: 8, max: 200 });
    // Public registration always creates a customer; admins are provisioned out of band.
    const region = body.region === undefined ? null : parseRegion(body.region);
    const user = await createUser(pool, email, password, 'customer', region);
    res.status(201).json({ user: publicUser(user), token: tokens.sign(user) });
  });

  r.post('/login', async (req, res) => {
    const body = asObject(req.body);
    const email = normalizeEmail(requireString(body, 'email', { max: 254 }));
    const password = requireString(body, 'password', { max: 200 });
    const { rows } = await pool.query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
    const user = rows[0];
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      throw unauthorized('Invalid email or password');
    }
    res.json({ user: publicUser(user), token: tokens.sign(user) });
  });

  r.get('/me', authenticate(tokens, pool), async (req, res) => {
    const { rows } = await pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [req.user!.id]);
    if (!rows[0]) throw notFound('User not found');
    res.json({ user: publicUser(rows[0]) });
  });

  return r;
}
