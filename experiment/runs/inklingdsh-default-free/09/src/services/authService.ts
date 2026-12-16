import bcrypt from 'bcryptjs';
import { query } from '../db';
import { badRequest, conflict, unauthorized } from '../errors';
import { User, UserRole } from '../types';
import { normalizeRegion } from '../utils/region';
import { signToken } from '../middleware/auth';

const PASSWORD_MIN_LENGTH = 8;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export function validateEmail(email: unknown): string {
  if (typeof email !== 'string') throw badRequest('email is required');
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw badRequest('email is invalid');
  }
  return normalized;
}

export function validatePassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    throw badRequest(`password must be at least ${PASSWORD_MIN_LENGTH} characters`);
  }
  return password;
}

export async function createUser(params: {
  email: string;
  password: string;
  role: UserRole;
  region: unknown;
}): Promise<User> {
  const email = validateEmail(params.email);
  const password = validatePassword(params.password);
  const region = normalizeRegion(params.region);
  const passwordHash = await hashPassword(password);

  try {
    const { rows } = await query<User>(
      `INSERT INTO users (email, password_hash, role, region)
       VALUES ($1, $2, $3, $4)
       RETURNING id, email, role, region, created_at`,
      [email, passwordHash, params.role, region]
    );
    return rows[0];
  } catch (err: any) {
    if (err?.code === '23505') throw conflict('Email is already registered');
    throw err;
  }
}

export async function login(params: {
  email: string;
  password: string;
}): Promise<{ user: User; token: string }> {
  const email = validateEmail(params.email);
  if (typeof params.password !== 'string') throw unauthorized('Invalid credentials');

  const { rows } = await query<User & { password_hash: string }>(
    'SELECT id, email, role, region, created_at, password_hash FROM users WHERE email = $1',
    [email]
  );
  const row = rows[0];
  // Compare even on a miss to reduce timing signal; `row` may be absent.
  const passwordHash = row
    ? row.password_hash
    : '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
  const ok = await bcrypt.compare(params.password, passwordHash);

  if (!row || !ok) throw unauthorized('Invalid email or password');

  const user: User = { id: row.id, email: row.email, role: row.role, region: row.region ?? null, created_at: row.created_at };
  const token = signToken({ id: user.id, email: user.email, role: user.role, region: user.region });
  return { user, token };
}
