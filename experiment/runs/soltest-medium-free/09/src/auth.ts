import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Request } from 'express';
import { Pool } from 'pg';
import { parseRegion } from './delivery';
import { bodyOf, HttpError } from './http';

const deriveKey = promisify(scrypt);
export const userRoles = ['customer', 'admin', 'manager', 'support'] as const;

export interface User {
  id: string;
  email: string;
  role: typeof userRoles[number];
  region: string | null;
}

interface Account extends User {
  password_hash: string;
}

function credentials({ email, password }: Record<string, unknown>) {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (normalizedEmail.includes('\0') || normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new HttpError(400, 'A valid email is required');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new HttpError(400, 'Password must be between 8 and 128 characters');
  }
  return { email: normalizedEmail, password };
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function register(pool: Pool, req: Request): Promise<User> {
  const body = bodyOf(req);
  const { email, password } = credentials(body);
  const region = parseRegion(body.region);
  const salt = randomBytes(16).toString('hex');
  const key = await deriveKey(password, salt, 64) as Buffer;
  const { rows } = await pool.query<User>(`
    INSERT INTO users (email, password_hash, region) VALUES ($1, $2, $3)
    ON CONFLICT (email) DO NOTHING RETURNING id, email, role, region
  `, [email, `${salt}:${key.toString('hex')}`, region]);
  if (!rows[0]) throw new HttpError(409, 'Email already registered');
  return rows[0];
}

export async function login(pool: Pool, req: Request): Promise<{ token: string; user: User }> {
  const { email, password } = credentials(bodyOf(req));
  const { rows: [account] } = await pool.query<Account>(
    'SELECT id, email, role, region, password_hash FROM users WHERE email = $1', [email],
  );
  const [salt, storedKey] = (account?.password_hash ?? `${'0'.repeat(32)}:${'0'.repeat(128)}`).split(':');
  const key = await deriveKey(password, salt, 64) as Buffer;
  if (!timingSafeEqual(key, Buffer.from(storedKey, 'hex')) || !account) {
    throw new HttpError(401, 'Invalid email or password');
  }
  const token = randomBytes(32).toString('hex');
  await pool.query('INSERT INTO sessions (token_hash, user_id) VALUES ($1, $2)', [hashToken(token), account.id]);
  return { token, user: { id: account.id, email: account.email, role: account.role, region: account.region } };
}

export async function authenticate(pool: Pool, req: Request): Promise<User> {
  const token = /^Bearer ([0-9a-f]{64})$/i.exec(req.get('Authorization') ?? '')?.[1];
  if (!token) throw new HttpError(401, 'Bearer token required');
  const { rows: [user] } = await pool.query<User>(`
    SELECT u.id, u.email, u.role, u.region FROM users u
    JOIN sessions s ON s.user_id = u.id
    WHERE s.token_hash = $1 AND s.expires_at > now()
  `, [hashToken(token)]);
  if (!user) throw new HttpError(401, 'Invalid or expired token');
  return user;
}
