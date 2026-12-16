import { Router } from 'express';
import type { Pool } from 'pg';
import { ROLES, authenticate, requireRole } from '../auth.js';
import type { Role, TokenService } from '../auth.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { publicUser } from '../users.js';
import type { UserRow } from '../users.js';
import { parseRegion } from '../region.js';
import { asObject, parseId } from '../validation.js';
import { parsePaging } from './products.js';

/** Staff administration: only an admin lists users and assigns roles. */
export function usersRouter(pool: Pool, tokens: TokenService): Router {
  const r = Router();
  r.use(authenticate(tokens, pool));
  r.use(requireRole('admin'));

  r.get('/', async (req, res) => {
    const { limit, offset } = parsePaging(req.query);
    const vals: unknown[] = [];
    let where = '';
    if (req.query.role !== undefined) {
      if (typeof req.query.role !== 'string' || !ROLES.includes(req.query.role as Role)) {
        throw badRequest('Invalid role filter');
      }
      vals.push(req.query.role);
      where = 'WHERE role = $1';
    }
    vals.push(limit, offset);
    const { rows } = await pool.query<UserRow>(
      `SELECT * FROM users ${where} ORDER BY id LIMIT $${vals.length - 1} OFFSET $${vals.length}`,
      vals,
    );
    res.json({ users: rows.map(publicUser) });
  });

  r.put('/:id/role', async (req, res) => {
    const id = parseId(req.params.id);
    const body = asObject(req.body);
    if (typeof body.role !== 'string' || !ROLES.includes(body.role as Role)) {
      throw badRequest(`Field "role" must be one of ${ROLES.join(', ')}`);
    }
    // Prevents the last admin from locking everybody out by accident.
    if (id === req.user!.id && body.role !== 'admin') {
      throw conflict('own_role', 'Admins cannot change their own role');
    }
    const { rows } = await pool.query<UserRow>('UPDATE users SET role = $1 WHERE id = $2 RETURNING *', [
      body.role,
      id,
    ]);
    if (!rows[0]) throw notFound('User not found');
    res.json({ user: publicUser(rows[0]) });
  });

  // Region of a user; null clears it (a staff member without a region sees no orders at all).
  // Admins cannot move themselves to another region, that would void the regional restriction.
  r.put('/:id/region', async (req, res) => {
    const id = parseId(req.params.id);
    const body = asObject(req.body);
    if (!('region' in body)) throw badRequest('Field "region" is required (a string or null)');
    const region = body.region === null ? null : parseRegion(body.region);
    if (id === req.user!.id) throw conflict('own_region', 'Admins cannot change their own region');
    const { rows } = await pool.query<UserRow>('UPDATE users SET region = $1 WHERE id = $2 RETURNING *', [
      region,
      id,
    ]);
    if (!rows[0]) throw notFound('User not found');
    res.json({ user: publicUser(rows[0]) });
  });

  return r;
}
