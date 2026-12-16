import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requirePermission } from '../auth';
import { pool } from '../db';
import { asyncHandler, HttpError, isUniqueViolation } from '../errors';
import { roleSchema } from '../permissions';
import { regionSchema } from '../regions';
import { credentials, hashPassword, publicUser, UserRow } from './auth';
import { idParam, pagination } from './common';

/** Управление пользователями и ролями — только для администратора (право users:manage). */
export const usersRouter = Router();

usersRouter.use(authenticate, requirePermission('users:manage'));

const listQuery = pagination.extend({ role: roleSchema.optional(), region: regionSchema.optional() });
const createBody = credentials.extend({ role: roleSchema, region: regionSchema.optional() });
const roleBody = z.object({ role: roleSchema });
// region: null — снять регион (сотрудник без региона не видит ни одного заказа)
const regionBody = z.object({ region: regionSchema.nullable() });

usersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { limit, offset, role, region } = listQuery.parse(req.query);
    const params: unknown[] = [];
    const conditions: string[] = [];
    if (role) {
      params.push(role);
      conditions.push(`role = $${params.length}`);
    }
    if (region) {
      params.push(region);
      conditions.push(`region = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const total = await pool.query(`SELECT count(*) AS total FROM users ${where}`, params);
    const { rows } = await pool.query<UserRow>(
      `SELECT id, email, role, region, created_at FROM users ${where}
       ORDER BY id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    res.json({ items: rows.map(publicUser), total: total.rows[0].total, limit, offset });
  }),
);

/**
 * Создать пользователя с произвольной ролью (в том числе менеджера и поддержки) и регионом.
 * Менеджеру, поддержке и администратору регион нужен: без него они не видят ни одного заказа.
 */
usersRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const { email, password, role, region } = createBody.parse(req.body);
    const hash = await hashPassword(password);
    try {
      const { rows } = await pool.query<UserRow>(
        `INSERT INTO users (email, password_hash, role, region) VALUES ($1, $2, $3, $4)
         RETURNING id, email, role, region, created_at`,
        [email, hash, role, region ?? null],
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
      `UPDATE users SET role = $2 WHERE id = $1 RETURNING id, email, role, region, created_at`,
      [id, role],
    );
    if (!rows[0]) throw new HttpError(404, 'user_not_found', 'Пользователь не найден');
    res.json(publicUser(rows[0]));
  }),
);

/**
 * Сменить регион пользователя (или снять: {"region": null}). Действует сразу, как и смена роли.
 * Свой регион менять нельзя: иначе администратор мог бы сам себе открыть заказы любого региона.
 */
usersRouter.patch(
  '/:id/region',
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { region } = regionBody.parse(req.body);
    if (id === currentUser(req).id) {
      throw new HttpError(409, 'cannot_change_own_region', 'Нельзя изменить собственный регион');
    }
    const { rows } = await pool.query<UserRow>(
      `UPDATE users SET region = $2 WHERE id = $1 RETURNING id, email, role, region, created_at`,
      [id, region],
    );
    if (!rows[0]) throw new HttpError(404, 'user_not_found', 'Пользователь не найден');
    res.json(publicUser(rows[0]));
  }),
);
