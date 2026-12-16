import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import type { AuthUser, Role } from '../auth';
import { conflict, unauthorized } from '../errors';
import { assertRegionExists } from '../regions';

const BCRYPT_ROUNDS = 10;

export interface PublicUser extends AuthUser {
  createdAt: string;
}

interface UserRow {
  id: number;
  email: string;
  role: Role;
  region: string | null;
  password_hash: string;
  created_at: Date;
}

const toPublic = (r: UserRow): PublicUser => ({
  id: r.id,
  email: r.email,
  role: r.role,
  region: r.region,
  createdAt: r.created_at.toISOString(),
});

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function registerUser(
  pool: Pool,
  email: string,
  password: string,
  role: Role = 'customer',
  region: string | null = null,
): Promise<PublicUser> {
  if (region !== null) await assertRegionExists(pool, region);
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const { rows } = await pool.query<UserRow>(
    `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING
     RETURNING *`,
    [normalizeEmail(email), hash, role, region],
  );
  if (rows.length === 0) {
    throw conflict('email_taken', 'A user with this email already exists');
  }
  return toPublic(rows[0]);
}

// Used to keep login timing similar whether or not the email exists.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_ROUNDS);

export async function authenticate(pool: Pool, email: string, password: string): Promise<PublicUser> {
  const { rows } = await pool.query<UserRow>('SELECT * FROM users WHERE email = $1', [normalizeEmail(email)]);
  const row = rows[0];
  const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok) {
    throw unauthorized('Invalid email or password');
  }
  return toPublic(row);
}

export async function getUser(pool: Pool, id: number): Promise<PublicUser | null> {
  const { rows } = await pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
  return rows[0] ? toPublic(rows[0]) : null;
}

export async function listUsers(pool: Pool): Promise<PublicUser[]> {
  const { rows } = await pool.query<UserRow>('SELECT * FROM users ORDER BY id');
  return rows.map(toPublic);
}

export async function setUserRole(pool: Pool, id: number, role: Role): Promise<PublicUser | null> {
  const { rows } = await pool.query<UserRow>('UPDATE users SET role = $2 WHERE id = $1 RETURNING *', [id, role]);
  return rows[0] ? toPublic(rows[0]) : null;
}

/** Sets (or, with null, clears) the user's region. */
export async function setUserRegion(pool: Pool, id: number, region: string | null): Promise<PublicUser | null> {
  if (region !== null) await assertRegionExists(pool, region);
  const { rows } = await pool.query<UserRow>('UPDATE users SET region = $2 WHERE id = $1 RETURNING *', [id, region]);
  return rows[0] ? toPublic(rows[0]) : null;
}

/**
 * Creates the bootstrap administrator if it does not exist yet. An existing account
 * with that email is promoted to admin; its password is left untouched. The region (the
 * admin handles orders of that region only) is set when given.
 */
export async function ensureAdmin(pool: Pool, email: string, password: string, region?: string): Promise<void> {
  if (region) await assertRegionExists(pool, region);
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  await pool.query(
    `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, 'admin', $3)
     ON CONFLICT (email) DO UPDATE SET role = 'admin', region = COALESCE($3, users.region)`,
    [normalizeEmail(email), hash, region ?? null],
  );
}
