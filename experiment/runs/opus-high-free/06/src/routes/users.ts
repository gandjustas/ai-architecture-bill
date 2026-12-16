import { Router } from 'express';
import { z } from 'zod';
import { AuthUser } from '../auth';
import { pool } from '../db';
import { conflict, notFound } from '../errors';
import { asyncHandler, idSchema, paginationSchema, parse } from '../http';
import { authenticate, currentUser, requirePermission } from '../middleware/auth';
import { permissionsOf, ROLES } from '../permissions';

/** User and role administration (admins). Self-registration always yields a customer. */

const listQuerySchema = paginationSchema.extend({
  role: z.enum(ROLES).optional(),
});

const setRoleSchema = z.object({ role: z.enum(ROLES) });

export const usersRouter = Router();
usersRouter.use(authenticate, requirePermission('users:manage'));

usersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = parse(listQuerySchema, req.query);
    const { rows } = await pool.query(
      `SELECT id, email, role, created_at AS "createdAt"
         FROM users
        WHERE ($1::text IS NULL OR role = $1)
        ORDER BY id
        LIMIT $2 OFFSET $3`,
      [q.role ?? null, q.limit, q.offset],
    );
    res.json({ items: rows, limit: q.limit, offset: q.offset });
  }),
);

usersRouter.put(
  '/:id/role',
  asyncHandler(async (req, res) => {
    const actor = currentUser(req);
    const id = parse(idSchema, req.params.id);
    const { role } = parse(setRoleSchema, req.body);

    // Prevents an admin from locking themselves (and possibly everyone) out.
    if (id === actor.id) {
      throw conflict('cannot_change_own_role', 'Administrators cannot change their own role');
    }

    const { rows } = await pool.query<AuthUser>(
      'UPDATE users SET role = $2 WHERE id = $1 RETURNING id, email, role',
      [id, role],
    );
    if (!rows[0]) throw notFound('User not found');
    // Takes effect on the user's next request: the role is re-read from the DB every time.
    res.json({ user: rows[0], permissions: permissionsOf(rows[0].role) });
  }),
);
