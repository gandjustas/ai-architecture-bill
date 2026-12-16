import { Router } from 'express';
import { z } from 'zod';
import { AuthUser } from '../auth';
import { pool } from '../db';
import { conflict, forbidden, notFound } from '../errors';
import { asyncHandler, idSchema, paginationSchema, parse } from '../http';
import { authenticate, currentUser, requirePermission } from '../middleware/auth';
import { permissionsOf, ROLES } from '../permissions';
import { assertRegionExists, regionCodeSchema } from '../regions';

/*
 * User, role and region administration (admins). Self-registration always yields a customer.
 *
 * Regional, like order access: an administrator sees and manages users of their own
 * region and users without a region, and can assign users only to their own region
 * (or remove the region). Otherwise an admin of one region could appoint staff in
 * another region and so reach its orders. Nobody changes their own role or region.
 */

const listQuerySchema = paginationSchema.extend({
  role: z.enum(ROLES).optional(),
});

const setRoleSchema = z.object({ role: z.enum(ROLES) });
const setRegionSchema = z.object({ region: regionCodeSchema.nullable() });

const USER_COLUMNS = 'id, email, role, region';

export const usersRouter = Router();
usersRouter.use(authenticate, requirePermission('users:manage'));

usersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const actor = currentUser(req);
    const q = parse(listQuerySchema, req.query);
    const { rows } = await pool.query(
      `SELECT ${USER_COLUMNS}, created_at AS "createdAt"
         FROM users
        WHERE (region IS NULL OR region = $1)
          AND ($2::text IS NULL OR role = $2)
        ORDER BY id
        LIMIT $3 OFFSET $4`,
      [actor.region, q.role ?? null, q.limit, q.offset],
    );
    res.json({ items: rows, limit: q.limit, offset: q.offset });
  }),
);

/**
 * Applies `assignment` to a user the actor may manage. The WHERE clause re-checks the
 * target's region atomically with the update.
 */
async function updateManagedUser(
  actor: AuthUser,
  id: number,
  assignment: string,
  value: string | null,
): Promise<AuthUser> {
  // Prevents an admin from locking themselves out or moving themselves to another region.
  if (id === actor.id) {
    throw conflict('cannot_change_own_account', 'Administrators cannot change their own role or region');
  }
  const { rows } = await pool.query<AuthUser>(
    `UPDATE users SET ${assignment} = $2
      WHERE id = $1 AND (region IS NULL OR region = $3)
      RETURNING ${USER_COLUMNS}`,
    [id, value, actor.region],
  );
  // A user of another region is reported as not found, like orders of another region.
  if (!rows[0]) throw notFound('User not found');
  return rows[0];
}

usersRouter.put(
  '/:id/role',
  asyncHandler(async (req, res) => {
    const actor = currentUser(req);
    const id = parse(idSchema, req.params.id);
    const { role } = parse(setRoleSchema, req.body);
    const user = await updateManagedUser(actor, id, 'role', role);
    // Takes effect on the user's next request: role and region are re-read from the DB every time.
    res.json({ user, permissions: permissionsOf(user.role) });
  }),
);

/** `{region}`: the admin's own region, or null to release the user. */
usersRouter.put(
  '/:id/region',
  asyncHandler(async (req, res) => {
    const actor = currentUser(req);
    const id = parse(idSchema, req.params.id);
    const { region } = parse(setRegionSchema, req.body);
    if (region !== null) {
      await assertRegionExists(pool, region);
      if (region !== actor.region) throw forbidden('You can assign users only to your own region');
    }
    const user = await updateManagedUser(actor, id, 'region', region);
    res.json({ user, permissions: permissionsOf(user.role) });
  }),
);
