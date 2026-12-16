import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { db } from './db.js';
import { HttpError } from './http.js';
import { region } from './region.js';

export type User = {
  id: string;
  email: string;
  region: string | null;
  role: 'customer' | 'manager' | 'admin' | 'support';
};

declare global {
  namespace Express {
    interface Locals {
      user: User;
      tokenHash: Buffer;
    }
  }
}

const credentials = z.object({
  email: z.string().trim().max(254).email().toLowerCase(),
  password: z.string().min(8).max(128)
}).strict();

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}

function digest(token: string) {
  return createHash('sha256').update(token).digest();
}

export const auth = Router();

auth.post('/register', async (req, res) => {
  const { email, password, region: userRegion } = credentials.extend({ region }).parse(req.body);
  const salt = randomBytes(16).toString('hex');
  const key = await derive(password, salt);
  const result = await db.query<User>(
    `INSERT INTO users(email, password_hash, region) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING RETURNING id, email, role, region`,
    [email, salt + ':' + key.toString('hex'), userRegion]
  );
  if (!result.rowCount) throw new HttpError(409, 'Email уже зарегистрирован');
  res.status(201).json(result.rows[0]);
});

auth.post('/login', async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const { rows: [user] } = await db.query<User & { password_hash: string }>(
    'SELECT id, email, role, region, password_hash FROM users WHERE email = $1', [email]
  );
  const [salt, hash] = (user?.password_hash ?? '00000000000000000000000000000000:').split(':');
  const key = await derive(password, salt);
  if (!user || !timingSafeEqual(key, Buffer.from(hash, 'hex'))) {
    throw new HttpError(401, 'Неверный email или пароль');
  }
  const token = randomBytes(32).toString('hex');
  const { rows: [session] } = await db.query(
    `INSERT INTO sessions(token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + interval '24 hours') RETURNING expires_at`,
    [digest(token), user.id]
  );
  res.set('Cache-Control', 'no-store').json({
    token, expires_at: session.expires_at,
    user: { id: user.id, email: user.email, role: user.role, region: user.region }
  });
});

export const authenticated: RequestHandler = async (req, res, next) => {
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(req.get('Authorization') ?? '')?.[1];
  if (!token) throw new HttpError(401, 'Требуется авторизация');
  const tokenHash = digest(token);
  const { rows: [user] } = await db.query<User>(
    `SELECT u.id, u.email, u.role, u.region FROM users u JOIN sessions s ON s.user_id = u.id
     WHERE s.token_hash = $1 AND s.expires_at > now()`, [tokenHash]
  );
  if (!user) throw new HttpError(401, 'Сессия недействительна');
  res.locals.user = user;
  res.locals.tokenHash = tokenHash;
  next();
};

auth.post('/logout', authenticated, async (_req, res) => {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [res.locals.tokenHash]);
  res.sendStatus(204);
});

export function requireRole(...roles: User['role'][]): RequestHandler {
  return (_req, res, next) => {
    if (!roles.includes(res.locals.user.role)) throw new HttpError(403, 'Недостаточно прав');
    next();
  };
}
