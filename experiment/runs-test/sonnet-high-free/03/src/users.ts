import type { Pool } from 'pg';
import { hashPassword } from './auth.js';
import type { Role } from './auth.js';
import { conflict } from './errors.js';

export interface UserRow {
  id: number;
  email: string;
  role: Role;
  password_hash: string;
  created_at: Date;
}

export const publicUser = (u: Pick<UserRow, 'id' | 'email' | 'role'>) => ({
  id: u.id,
  email: u.email,
  role: u.role,
});

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function createUser(
  pool: Pool,
  email: string,
  password: string,
  role: Role = 'customer',
): Promise<UserRow> {
  const hash = await hashPassword(password);
  try {
    const { rows } = await pool.query<UserRow>(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING *`,
      [normalizeEmail(email), hash, role],
    );
    return rows[0]!;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      throw conflict('email_taken', 'A user with this email already exists');
    }
    throw err;
  }
}

/** Creates the admin account if missing; makes sure the account has the admin role. */
export async function ensureAdmin(pool: Pool, email: string, password: string): Promise<void> {
  const hash = await hashPassword(password);
  await pool.query(
    `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'admin')
     ON CONFLICT (email) DO UPDATE SET role = 'admin'`,
    [normalizeEmail(email), hash],
  );
}
