import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Express, RequestHandler } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import { ApiError } from './db';
import { regionSchema, User } from './access';

declare global {
  namespace Express {
    interface Locals {
      user: User;
    }
  }
}

const derive = promisify(scrypt);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(8).max(256)
});

export function authRoutes(app: Express, pool: Pool) {
  app.post('/auth/register', async (req, res) => {
    const { email, password, region } = credentials.extend({ region: regionSchema }).parse(req.body);
    const salt = randomBytes(16).toString('hex');
    const hash = await derive(password, salt, 64) as Buffer;
    const { rows } = await pool.query(
      `INSERT INTO users(email,password_hash,region) VALUES ($1,$2,$3)
       ON CONFLICT DO NOTHING RETURNING id,email,role,region`, [email, salt + ':' + hash.toString('hex'), region]);
    if (!rows.length) throw new ApiError(409, 'Email уже занят');
    res.status(201).json(rows[0]);
  });

  app.post('/auth/login', async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const { rows: [user] } = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
    const [salt, expected] = (user?.password_hash ?? 'missing:').split(':');
    const hash = await derive(password, salt, 64) as Buffer;
    if (!user || !timingSafeEqual(hash, Buffer.from(expected, 'hex'))) {
      throw new ApiError(401, 'Неверный email или пароль');
    }
    const token = randomBytes(32).toString('hex');
    await pool.query('INSERT INTO sessions(token_hash,user_id) VALUES ($1,$2)', [digest(token), user.id]);
    res.json({ token, user: { id: user.id, email, role: user.role, region: user.region } });
  });
}

export function authenticate(pool: Pool): RequestHandler {
  return async (req, res, next) => {
    const token = /^Bearer ([0-9a-f]{64})$/i.exec(req.get('authorization') ?? '')?.[1];
    if (!token) throw new ApiError(401, 'Требуется вход');
    const { rows } = await pool.query<User>(
      `SELECT id,role,region FROM users JOIN sessions ON users.id=sessions.user_id
       WHERE token_hash=$1 AND expires_at>now()`, [digest(token)]);
    if (!rows.length) throw new ApiError(401, 'Сессия недействительна');
    res.locals.user = rows[0];
    next();
  };
}

export const adminOnly: RequestHandler = (_req, res, next) => {
  if (res.locals.user.role !== 'admin') throw new ApiError(403, 'Требуются права администратора');
  next();
};
