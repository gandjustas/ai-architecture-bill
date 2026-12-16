import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler, badRequest, HttpError, notFound } from '../errors';
import { AuthedRequest, requireAuth, requirePermission } from '../auth';
import { ROLES } from '../permissions';

/** Управление пользователями, ролями и регионами (users:manage — администратор). */
const router = Router();
router.use(requireAuth, requirePermission('users:manage'));

const listQuery = z.object({
  role: z.enum(ROLES).optional(),
  region: z.string().trim().toUpperCase().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const SELECT_USER = `SELECT id, email, role, region, created_at AS "createdAt" FROM users`;

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = listQuery.parse(req.query);
    const result = await pool.query(
      `${SELECT_USER}
       WHERE ($1::text IS NULL OR role = $1) AND ($2::text IS NULL OR region = $2)
       ORDER BY id LIMIT $3 OFFSET $4`,
      [q.role ?? null, q.region ?? null, q.limit, q.offset],
    );
    res.json({ items: result.rows });
  }),
);

// Назначение роли: customer, manager, support, admin. Изменение действует сразу (роль читается из БД).
router.patch(
  '/:id/role',
  asyncHandler<AuthedRequest>(async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const { role } = z.object({ role: z.enum(ROLES) }).parse(req.body);
    if (id === req.user.id && role !== 'admin') {
      // Защита от случайной потери доступа администратором.
      throw badRequest('Administrator cannot remove own admin role');
    }
    const result = await pool.query(`UPDATE users SET role = $2 WHERE id = $1 RETURNING id`, [id, role]);
    if (!result.rows[0]) throw notFound('User not found');
    res.json((await pool.query(`${SELECT_USER} WHERE id = $1`, [id])).rows[0]);
  }),
);

// Назначение региона сотрудника (код из справочника regions) или null — снять регион.
router.patch(
  '/:id/region',
  asyncHandler(async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const { region } = z
      .object({ region: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,16}$/).nullable() })
      .parse(req.body);
    if (region !== null) {
      const exists = await pool.query('SELECT 1 FROM regions WHERE code = $1', [region]);
      if (!exists.rowCount) throw new HttpError(400, 'invalid_region', 'Unknown region', { region });
    }
    const result = await pool.query(`UPDATE users SET region = $2 WHERE id = $1 RETURNING id`, [id, region]);
    if (!result.rows[0]) throw notFound('User not found');
    res.json((await pool.query(`${SELECT_USER} WHERE id = $1`, [id])).rows[0]);
  }),
);

export default router;
