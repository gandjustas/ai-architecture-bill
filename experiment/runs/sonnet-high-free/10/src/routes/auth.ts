import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, Role, signToken } from '../auth';
import { pool } from '../db';
import { asyncHandler, HttpError, isUniqueViolation } from '../errors';
import { normalizeRegion, regionSchema } from '../regions';

export const authRouter = Router();

const BCRYPT_ROUNDS = 10;
// Хеш-пустышка: при входе несуществующего пользователя всё равно выполняем bcrypt.compare,
// чтобы время ответа не выдавало, зарегистрирован ли e-mail.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_ROUNDS);

export const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  // bcrypt учитывает только первые 72 байта пароля
  password: z.string().min(8).max(72),
});

export interface UserRow {
  id: number;
  email: string;
  role: Role;
  region: string | null;
  created_at: Date;
}

export function publicUser(row: UserRow) {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    region: row.region,
    createdAt: row.created_at.toISOString(),
  };
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

/**
 * Регистрация. Всегда создаёт покупателя (необязательный `region` — его регион); администратор
 * заводится через ADMIN_EMAIL/ADMIN_PASSWORD/ADMIN_REGION. Регион покупателя на доступ к его заказам
 * не влияет: регион заказа берётся из адреса доставки.
 */
authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const { email, password, region } = credentials.extend({ region: regionSchema.optional() }).parse(req.body);
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    try {
      const { rows } = await pool.query<UserRow>(
        `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, 'customer', $3)
         RETURNING id, email, role, region, created_at`,
        [email, hash, region ?? null],
      );
      const user = rows[0];
      res.status(201).json({ user: publicUser(user), token: signToken({ id: user.id, role: user.role }) });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new HttpError(409, 'email_taken', 'Пользователь с таким e-mail уже зарегистрирован');
      }
      throw err;
    }
  }),
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const { rows } = await pool.query<UserRow & { password_hash: string }>(
      'SELECT id, email, role, region, created_at, password_hash FROM users WHERE email = $1',
      [email],
    );
    const row = rows[0];
    const ok = await bcrypt.compare(password, row ? row.password_hash : DUMMY_HASH);
    if (!row || !ok) {
      throw new HttpError(401, 'invalid_credentials', 'Неверный e-mail или пароль');
    }
    res.json({ user: publicUser(row), token: signToken({ id: row.id, role: row.role }) });
  }),
);

authRouter.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    const { id } = currentUser(req);
    const { rows } = await pool.query<UserRow>(
      'SELECT id, email, role, region, created_at FROM users WHERE id = $1',
      [id],
    );
    if (!rows[0]) throw new HttpError(401, 'unauthorized', 'Пользователь не найден');
    res.json({ user: publicUser(rows[0]) });
  }),
);

/**
 * Создаёт администратора из переменных окружения, если его ещё нет. `region` — его регион
 * (ADMIN_REGION): без региона администратор не видит ни одного заказа. У уже существующего
 * администратора регион проставляется, только если он ещё не задан.
 */
export async function ensureAdmin(email: string, password: string, region?: string): Promise<void> {
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  await pool.query(
    `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, 'admin', $3)
     ON CONFLICT (email) DO UPDATE SET region = COALESCE(users.region, EXCLUDED.region)`,
    [email, hash, region ? normalizeRegion(region) : null],
  );
}
