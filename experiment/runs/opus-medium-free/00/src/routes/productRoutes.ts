import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler, badRequest, notFound } from '../errors';
import { requireAuth, requireRole } from '../auth';

const router = Router();

const idParam = z.coerce.number().int().positive();

const createSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).default(''),
  priceKopecks: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  stock: z.number().int().nonnegative().max(2_147_483_647),
  isActive: z.boolean().default(true),
});

const updateSchema = createSchema.partial();

const listQuery = z.object({
  includeInactive: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const SELECT_PRODUCT = `
  SELECT id, name, description, price_kopecks AS "priceKopecks", stock,
         is_active AS "isActive", created_at AS "createdAt", updated_at AS "updatedAt"
  FROM products`;

// Каталог публичный: неактивные товары скрыты.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = listQuery.parse(req.query);
    const result = await pool.query(
      `${SELECT_PRODUCT} WHERE is_active ORDER BY id LIMIT $1 OFFSET $2`,
      [q.limit, q.offset],
    );
    res.json({ items: result.rows });
  }),
);

// Админский список, включая неактивные.
router.get(
  '/admin/all',
  requireAuth,
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    const q = listQuery.parse(req.query);
    const result = await pool.query(`${SELECT_PRODUCT} ORDER BY id LIMIT $1 OFFSET $2`, [q.limit, q.offset]);
    res.json({ items: result.rows });
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const result = await pool.query(`${SELECT_PRODUCT} WHERE id = $1 AND is_active`, [id]);
    if (!result.rows[0]) throw notFound('Product not found');
    res.json(result.rows[0]);
  }),
);

router.post(
  '/',
  requireAuth,
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    const p = createSchema.parse(req.body);
    const result = await pool.query(
      `INSERT INTO products (name, description, price_kopecks, stock, is_active)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [p.name, p.description, p.priceKopecks, p.stock, p.isActive],
    );
    const created = await pool.query(`${SELECT_PRODUCT} WHERE id = $1`, [result.rows[0].id]);
    res.status(201).json(created.rows[0]);
  }),
);

router.patch(
  '/:id',
  requireAuth,
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const p = updateSchema.parse(req.body);
    const columns: Record<string, unknown> = {
      name: p.name,
      description: p.description,
      price_kopecks: p.priceKopecks,
      stock: p.stock,
      is_active: p.isActive,
    };
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [column, value] of Object.entries(columns)) {
      if (value !== undefined) {
        values.push(value);
        sets.push(`${column} = $${values.length}`);
      }
    }
    if (sets.length === 0) throw badRequest('Nothing to update');
    values.push(id);
    const result = await pool.query(
      `UPDATE products SET ${sets.join(', ')}, updated_at = now() WHERE id = $${values.length} RETURNING id`,
      values,
    );
    if (!result.rows[0]) throw notFound('Product not found');
    const updated = await pool.query(`${SELECT_PRODUCT} WHERE id = $1`, [id]);
    res.json(updated.rows[0]);
  }),
);

export default router;
