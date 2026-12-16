import { pool } from '../../db/pool';
import { HttpError } from '../../lib/errors';
import { hashPassword, verifyPassword } from '../../lib/password';
import { Region } from '../../lib/regions';

export type Role = 'customer' | 'manager' | 'support' | 'admin';

/** Сотрудники: видят заказы/платежи в объёме своих полномочий и своего региона. */
export const STAFF_ROLES: readonly Role[] = ['manager', 'support', 'admin'];

export function isStaff(role: Role): boolean {
  return STAFF_ROLES.includes(role);
}

export interface UserRecord {
  id: number;
  email: string;
  name: string;
  role: Role;
  region: Region;
  password_hash: string;
  created_at: Date;
}

export interface PublicUser {
  id: number;
  email: string;
  name: string;
  role: Role;
  region: Region;
  createdAt: Date;
}

function toPublicUser(row: UserRecord): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    region: row.region,
    createdAt: row.created_at,
  };
}

/** Регистрация: роль всегда "customer", сотрудников создаёт seed-скрипт. */
export async function registerUser(
  email: string,
  password: string,
  name: string,
  region: Region,
): Promise<PublicUser> {
  const normalizedEmail = email.trim().toLowerCase();
  const existing = await pool.query('SELECT 1 FROM users WHERE email = $1', [normalizedEmail]);
  if (existing.rowCount && existing.rowCount > 0) {
    throw new HttpError(409, 'Пользователь с таким email уже зарегистрирован');
  }
  const passwordHash = await hashPassword(password);
  const { rows } = await pool.query<UserRecord>(
    `INSERT INTO users (email, password_hash, name, role, region)
     VALUES ($1, $2, $3, 'customer', $4)
     RETURNING *`,
    [normalizedEmail, passwordHash, name.trim(), region],
  );
  return toPublicUser(rows[0]);
}

export async function loginUser(email: string, password: string): Promise<PublicUser> {
  const { rows } = await pool.query<UserRecord>(
    'SELECT * FROM users WHERE email = $1',
    [email.trim().toLowerCase()],
  );
  const user = rows[0];
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    throw new HttpError(401, 'Неверный email или пароль');
  }
  return toPublicUser(user);
}

export async function getUserById(id: number): Promise<PublicUser> {
  const { rows } = await pool.query<UserRecord>('SELECT * FROM users WHERE id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'Пользователь не найден');
  return toPublicUser(rows[0]);
}
