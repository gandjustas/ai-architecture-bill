import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requirePermission } from '../auth';
import { pool } from '../db';
import { asyncHandler, HttpError, isUniqueViolation } from '../errors';
import { roleSchema } from '../permissions';
import { credentials, hashPassword, publicUser, UserRow } from './auth';
import { idParam, pagination } from './common';

/** Управление пользователями и ролями — только для администратора (право users:manage). */
export const usersRouter = Router();

usersRouter.use(authenticate, requirePermission('users:manage'));

const listQuery = pagination.extend({ role: roleSchema.optional() });
const createBody = credentials.extend({ role: roleSchema });
const roleBody = z.object({ role: roleSchema });

usersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { limit, offset, role } = listQuery.parse(req.query);
    const params: unknown[] = [];
    let where = '';
    if (role) {
      params.push(role);
      where = `WHERE role = $1`;
    }
    const total = await pool.query(`SELECT count(*) AS total FROM users ${where}`, params);
    const { rows } = await pool.query<UserRow>(
      `SELECT id, email, role, created_at FROM users ${where}
       ORDER BY id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    res.json({ items: rows.map(publicUser), total: total.rows[0].total, limit, offset });
  }),
);

/** Создать пользователя с произвольной ролью (в том числе менеджера и поддержки). */
usersRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const { email, password, role } = createBody.parse(req.body);
    const hash = await hashPassword(password);
    try {
      const { rows } = await pool.query<UserRow>(
        `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3)
         RETURNING id, email, role, created_at`,
        [email, hash, role],
      );
      res.status(201).json(publicUser(rows[0]));
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new HttpError(409, 'email_taken', 'Пользователь с таким e-mail уже зарегистрирован');
      }
      throw err;
    }
  }),
);

/**
 * Сменить роль. Изменение действует сразу: роль берётся из БД при каждом запросе, а не из токена.
 * Свою роль менять нельзя — так в системе всегда остаётся хотя бы один администратор.
 */
usersRouter.patch(
  '/:id/role',
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { role } = roleBody.parse(req.body);
    if (id === currentUser(req).id) {
      throw new HttpError(409, 'cannot_change_own_role', 'Нельзя изменить собственную роль');
    }
    const { rows } = await pool.query<UserRow>(
      `UPDATE users SET role = $2 WHERE id = $1 RETURNING id, email, role, created_at`,
      [id, role],
    );
    if (!rows[0]) throw new HttpError(404, 'user_not_found', 'Пользователь не найден');
    res.json(publicUser(rows[0]));
  }),
);
