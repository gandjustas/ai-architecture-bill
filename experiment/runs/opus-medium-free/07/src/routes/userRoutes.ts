import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler, badRequest, notFound } from '../errors';
import { AuthedRequest, requireAuth, requirePermission } from '../auth';
import { ROLES } from '../permissions';

/** Управление пользователями и ролями (users:manage — администратор). */
const router = Router();
router.use(requireAuth, requirePermission('users:manage'));

const listQuery = z.object({
  role: z.enum(ROLES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = listQuery.parse(req.query);
    const result = await pool.query(
      `SELECT id, email, role, created_at AS "createdAt" FROM users
       WHERE ($1::text IS NULL OR role = $1)
       ORDER BY id LIMIT $2 OFFSET $3`,
      [q.role ?? null, q.limit, q.offset],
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
    const result = await pool.query(
      `UPDATE users SET role = $2 WHERE id = $1 RETURNING id, email, role, created_at AS "createdAt"`,
      [id, role],
    );
    if (!result.rows[0]) throw notFound('User not found');
    res.json(result.rows[0]);
  }),
);

export default router;
