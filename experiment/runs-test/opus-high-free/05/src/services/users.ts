import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import type { AuthUser, Role } from '../auth';
import { conflict, unauthorized } from '../errors';

const BCRYPT_ROUNDS = 10;

export interface PublicUser extends AuthUser {
  createdAt: string;
}

interface UserRow {
  id: number;
  email: string;
  role: Role;
  password_hash: string;
  created_at: Date;
}

const toPublic = (r: UserRow): PublicUser => ({
  id: r.id,
  email: r.email,
  role: r.role,
  createdAt: r.created_at.toISOString(),
});

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function registerUser(pool: Pool, email: string, password: string, role: Role = 'customer'): Promise<PublicUser> {
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const { rows } = await pool.query<UserRow>(
    `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING
     RETURNING *`,
    [normalizeEmail(email), hash, role],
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

/**
 * Creates the bootstrap administrator if it does not exist yet. An existing account
 * with that email is promoted to admin; its password is left untouched.
 */
export async function ensureAdmin(pool: Pool, email: string, password: string): Promise<void> {
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  await pool.query(
    `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'admin')
     ON CONFLICT (email) DO UPDATE SET role = 'admin'`,
    [normalizeEmail(email), hash],
  );
}
