import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler, badRequest, notFound } from '../errors';
import { requireAuth, requirePermission } from '../auth';
import { currencySchema } from '../currency';

const router = Router();

const idParam = z.coerce.number().int().positive();

const createSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).default(''),
  // Цена в минимальных единицах валюты (копейки/центы).
  priceKopecks: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  currency: currencySchema.default('RUB'),
  stock: z.number().int().nonnegative().max(2_147_483_647),
  isActive: z.boolean().default(true),
});

// В PATCH дефолты не подставляем: отсутствующее поле не меняется.
const updateSchema = createSchema
  .extend({ currency: currencySchema, description: z.string().max(5000), isActive: z.boolean() })
  .partial();

const listQuery = z.object({
  includeInactive: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const SELECT_PRODUCT = `
  SELECT id, name, description, price_kopecks AS "priceKopecks", currency, stock,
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
  requirePermission('products:manage'),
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
  requirePermission('products:manage'),
  asyncHandler(async (req, res) => {
    const p = createSchema.parse(req.body);
    const result = await pool.query(
      `INSERT INTO products (name, description, price_kopecks, currency, stock, is_active)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [p.name, p.description, p.priceKopecks, p.currency, p.stock, p.isActive],
    );
    const created = await pool.query(`${SELECT_PRODUCT} WHERE id = $1`, [result.rows[0].id]);
    res.status(201).json(created.rows[0]);
  }),
);

router.patch(
  '/:id',
  requireAuth,
  requirePermission('products:manage'),
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const p = updateSchema.parse(req.body);
    const columns: Record<string, unknown> = {
      name: p.name,
      description: p.description,
      price_kopecks: p.priceKopecks,
      // Смена валюты не влияет на уже оформленные заказы (у них своя валюта и цены).
      currency: p.currency,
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
