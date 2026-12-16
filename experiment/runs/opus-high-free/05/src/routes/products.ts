import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { badRequest, notFound } from '../errors';
import { asyncHandler, idSchema, paginationSchema, parse } from '../http';
import { authenticate, optionalAuthenticate, requirePermission } from '../middleware/auth';
import { hasPermission } from '../permissions';
import { CURRENCIES, MAX_PRICE_MINOR } from '../money';

const PRODUCT_COLUMNS = `
  id, name, description,
  price_minor AS "priceMinor",
  currency,
  stock,
  is_active   AS "isActive",
  created_at  AS "createdAt",
  updated_at  AS "updatedAt"`;

const MAX_STOCK = 1_000_000_000;

const productFields = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).default(''),
  /** Price in minor units of `currency` (kopecks, cents). */
  priceMinor: z.number().int().min(0).max(MAX_PRICE_MINOR),
  currency: z.enum(CURRENCIES),
  stock: z.number().int().min(0).max(MAX_STOCK),
  isActive: z.boolean().default(true),
});

const createSchema = productFields;

// Currency and price form one value: changing the currency without restating the
// price would silently reinterpret the number (e.g. 1000 RUB kopecks -> 1000 USD cents).
const updateSchema = productFields
  .partial()
  .strict()
  .refine((b) => b.currency === undefined || b.priceMinor !== undefined, {
    message: 'priceMinor is required when currency changes',
    path: ['priceMinor'],
  });

const listQuerySchema = paginationSchema.extend({
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  currency: z.enum(CURRENCIES).optional(),
});

// Request field -> column. Fixed whitelist, so building SET from it is injection-safe.
const UPDATABLE_COLUMNS = {
  name: 'name',
  description: 'description',
  priceMinor: 'price_minor',
  currency: 'currency',
  stock: 'stock',
  isActive: 'is_active',
} as const;

export const productsRouter = Router();

productsRouter.get(
  '/',
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const query = parse(listQuerySchema, req.query);
    // Inactive (withdrawn) products are visible to catalog managers only.
    const includeInactive = query.includeInactive && hasPermission(req.user, 'catalog:manage');
    const { rows } = await pool.query(
      `SELECT ${PRODUCT_COLUMNS}
         FROM products
        WHERE ($1::boolean OR is_active)
          AND ($2::text IS NULL OR currency = $2)
        ORDER BY id
        LIMIT $3 OFFSET $4`,
      [includeInactive, query.currency ?? null, query.limit, query.offset],
    );
    res.json({ items: rows, limit: query.limit, offset: query.offset });
  }),
);

productsRouter.get(
  '/:id',
  optionalAuthenticate,
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const canSeeInactive = hasPermission(req.user, 'catalog:manage');
    const { rows } = await pool.query(
      `SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = $1 AND ($2::boolean OR is_active)`,
      [id, canSeeInactive],
    );
    if (!rows[0]) throw notFound('Product not found');
    res.json(rows[0]);
  }),
);

productsRouter.post(
  '/',
  authenticate,
  requirePermission('catalog:manage'),
  asyncHandler(async (req, res) => {
    const body = parse(createSchema, req.body);
    const { rows } = await pool.query(
      `INSERT INTO products (name, description, price_minor, currency, stock, is_active)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING ${PRODUCT_COLUMNS}`,
      [body.name, body.description, body.priceMinor, body.currency, body.stock, body.isActive],
    );
    res.status(201).json(rows[0]);
  }),
);

productsRouter.patch(
  '/:id',
  authenticate,
  requirePermission('catalog:manage'),
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const body = parse(updateSchema, req.body);

    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [field, column] of Object.entries(UPDATABLE_COLUMNS)) {
      const value = body[field as keyof typeof body];
      if (value !== undefined) {
        values.push(value);
        sets.push(`${column} = $${values.length}`);
      }
    }
    if (sets.length === 0) throw badRequest('validation_error', 'No fields to update');

    values.push(id);
    const { rows } = await pool.query(
      `UPDATE products
          SET ${sets.join(', ')}, updated_at = now()
        WHERE id = $${values.length}
        RETURNING ${PRODUCT_COLUMNS}`,
      values,
    );
    if (!rows[0]) throw notFound('Product not found');
    res.json(rows[0]);
  }),
);

// Products referenced by orders cannot be hard-deleted, so "delete" withdraws them from sale.
productsRouter.delete(
  '/:id',
  authenticate,
  requirePermission('catalog:manage'),
  asyncHandler(async (req, res) => {
    const id = parse(idSchema, req.params.id);
    const { rowCount } = await pool.query(
      'UPDATE products SET is_active = FALSE, updated_at = now() WHERE id = $1',
      [id],
    );
    if (!rowCount) throw notFound('Product not found');
    res.status(204).end();
  }),
);
