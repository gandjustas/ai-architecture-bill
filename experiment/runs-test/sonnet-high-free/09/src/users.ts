import type { Pool } from 'pg';
import { hashPassword } from './auth.js';
import type { Role } from './auth.js';
import { conflict } from './errors.js';
import { normalizeRegion } from './region.js';

export interface UserRow {
  id: number;
  email: string;
  role: Role;
  password_hash: string;
  region: string | null;
  created_at: Date;
}

export const publicUser = (u: Pick<UserRow, 'id' | 'email' | 'role' | 'region'>) => ({
  id: u.id,
  email: u.email,
  role: u.role,
  region: u.region,
});

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function createUser(
  pool: Pool,
  email: string,
  password: string,
  role: Role = 'customer',
  region: string | null = null,
): Promise<UserRow> {
  const hash = await hashPassword(password);
  try {
    const { rows } = await pool.query<UserRow>(
      `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, $3, $4) RETURNING *`,
      [normalizeEmail(email), hash, role, region === null ? null : normalizeRegion(region)],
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
export async function ensureAdmin(
  pool: Pool,
  email: string,
  password: string,
  region: string | null = null,
): Promise<void> {
  const hash = await hashPassword(password);
  await pool.query(
    `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, 'admin', $3)
     ON CONFLICT (email) DO UPDATE SET role = 'admin', region = COALESCE(EXCLUDED.region, users.region)`,
    [normalizeEmail(email), hash, region === null ? null : normalizeRegion(region)],
  );
}
