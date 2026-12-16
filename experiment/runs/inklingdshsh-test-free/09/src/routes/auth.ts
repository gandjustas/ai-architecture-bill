import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { pool } from '../db.js';
import { signToken, requireAuth, AuthedRequest } from '../middleware/auth.js';
import { badRequest, unauthorized } from '../errors.js';
import { normalizeRegion } from '../regions.js';

export const authRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateCredentials(email: unknown, password: unknown) {
  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
    throw badRequest('Укажите корректный email');
  }
  if (typeof password !== 'string' || password.length < 8) {
    throw badRequest('Пароль должен содержать минимум 8 символов');
  }
  return { email: email.trim().toLowerCase(), password };
}

function publicUser(row: { id: number; email: string; name: string | null; role: string; region: string | null }) {
  return { id: row.id, email: row.email, name: row.name, role: row.role, region: row.region };
}

authRouter.post('/register', async (req, res, next) => {
  try {
    const { email, password } = validateCredentials(req.body?.email, req.body?.password);
    const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : null;
    const region = normalizeRegion(req.body?.region);
    if (!region) throw badRequest('Укажите регион (region)');
    if (region.length > 64) throw badRequest('Регион слишком длинный (максимум 64 символа)');

    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rowCount) throw badRequest('Пользователь с таким email уже существует');

    const passwordHash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      'INSERT INTO users (email, password_hash, name, role, region) VALUES ($1, $2, $3, \'buyer\', $4) RETURNING id, email, name, role, region',
      [email, passwordHash, name, region],
    );
    const user = result.rows[0];
    const token = signToken({ id: user.id, email: user.email, role: 'buyer', region: user.region });
    res.status(201).json({ token, user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const { email, password } = validateCredentials(req.body?.email, req.body?.password);
    const result = await pool.query('SELECT id, email, name, role, region, password_hash FROM users WHERE email = $1', [email]);
    const row = result.rows[0];
    if (!row) throw unauthorized('Неверный email или пароль');
    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) throw unauthorized('Неверный email или пароль');
    const token = signToken({ id: row.id, email: row.email, role: row.role, region: row.region });
    res.json({ token, user: publicUser(row) });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const result = await pool.query('SELECT id, email, name, role, region FROM users WHERE id = $1', [req.user!.id]);
    if (!result.rowCount) throw unauthorized();
    res.json({ user: publicUser(result.rows[0]) });
  } catch (err) {
    next(err);
  }
});
