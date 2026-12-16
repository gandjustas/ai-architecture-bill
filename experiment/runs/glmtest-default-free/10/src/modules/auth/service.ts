import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query } from '../../db';
import { config } from '../../config';
import { conflict, unauthorized } from '../../errors';
import type { AuthUser, Role } from '../../types';

interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  role: Role;
  region: string;
}

function toAuthUser(row: UserRow): AuthUser {
  return { id: row.id, email: row.email, role: row.role, region: row.region };
}

export function signToken(user: AuthUser): string {
  return jwt.sign({ sub: user.id, email: user.email, role: user.role, region: user.region }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  });
}

export async function registerUser(
  email: string,
  password: string,
  role: Role = 'customer',
  region = 'moscow',
): Promise<{ user: AuthUser; token: string }> {
  const existing = await query('SELECT id FROM users WHERE email = $1', [email]);
  if (existing.rowCount && existing.rowCount > 0) {
    throw conflict('Email is already registered');
  }

  const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
  try {
    const { rows } = await query<UserRow>(
      'INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, $3, $4) RETURNING id, email, password_hash, role, region',
      [email, passwordHash, role, region],
    );
    const user = toAuthUser(rows[0]);
    return { user, token: signToken(user) };
  } catch (error) {
    // Unique violation in case a concurrent registration won the race.
    if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505') {
      throw conflict('Email is already registered');
    }
    throw error;
  }
}

export async function loginUser(email: string, password: string): Promise<{ user: AuthUser; token: string }> {
  const { rows } = await query<UserRow>(
    'SELECT id, email, password_hash, role, region FROM users WHERE email = $1',
    [email],
  );
  const row = rows[0];
  if (!row) {
    throw unauthorized('Invalid email or password');
  }
  const matches = await bcrypt.compare(password, row.password_hash);
  if (!matches) {
    throw unauthorized('Invalid email or password');
  }
  const user = toAuthUser(row);
  return { user, token: signToken(user) };
}

export async function getUserById(id: number): Promise<AuthUser | null> {
  const { rows } = await query<UserRow>(
    'SELECT id, email, password_hash, role, region FROM users WHERE id = $1',
    [id],
  );
  return rows[0] ? toAuthUser(rows[0]) : null;
}
