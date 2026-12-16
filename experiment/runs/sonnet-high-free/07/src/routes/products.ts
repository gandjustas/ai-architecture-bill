import { Router } from 'express';
import { z } from 'zod';
import { authenticate, optionalAuth, requirePermission } from '../auth';
import { can } from '../permissions';
import { pool } from '../db';
import { currencySchema, DEFAULT_CURRENCY } from '../currency';
import { asyncHandler, HttpError } from '../errors';
import { idParam, MAX_INT, pagination } from './common';

export const productsRouter = Router();

// Цена — целое число минорных единиц валюты (копейки для RUB, центы для USD/EUR).
const productFields = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000),
  priceKopecks: z.number().int().min(0).max(MAX_INT),
  currency: currencySchema,
  stock: z.number().int().min(0).max(MAX_INT),
});

const createProduct = productFields.extend({
  description: productFields.shape.description.default(''),
  currency: currencySchema.default(DEFAULT_CURRENCY),
});

const updateProduct = productFields
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нужно передать хотя бы одно поле' });

const listQuery = pagination.extend({
  q: z.string().trim().max(100).optional(),
  currency: currencySchema.optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toProduct(row: any) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    priceKopecks: row.price_kopecks,
    currency: row.currency,
    stock: row.stock,
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** Публичный каталог. Администратор с ?includeInactive=true видит и скрытые товары. */
productsRouter.get(
  '/',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const { limit, offset, q, currency, includeInactive } = listQuery.parse(req.query);
    const showInactive = includeInactive && !!req.user && can(req.user.role, 'products:manage');

    const conditions: string[] = [];
    const params: unknown[] = [];
    if (!showInactive) conditions.push('is_active');
    if (q) {
      params.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
      conditions.push(`name ILIKE $${params.length}`);
    }
    if (currency) {
      params.push(currency);
      conditions.push(`currency = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const count = await pool.query(`SELECT count(*) AS total FROM products ${where}`, params);
    const { rows } = await pool.query(
      `SELECT * FROM products ${where} ORDER BY id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    res.json({ items: rows.map(toProduct), total: count.rows[0].total, limit, offset });
  }),
);

productsRouter.get(
  '/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { rows } = await pool.query('SELECT * FROM products WHERE id = $1', [id]);
    const row = rows[0];
    if (!row || (!row.is_active && !(req.user && can(req.user.role, 'products:manage')))) {
      throw new HttpError(404, 'product_not_found', 'Товар не найден');
    }
    res.json(toProduct(row));
  }),
);

productsRouter.post(
  '/',
  authenticate,
  requirePermission('products:manage'),
  asyncHandler(async (req, res) => {
    const body = createProduct.parse(req.body);
    const { rows } = await pool.query(
      `INSERT INTO products (name, description, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [body.name, body.description, body.priceKopecks, body.currency, body.stock],
    );
    res.status(201).json(toProduct(rows[0]));
  }),
);

const COLUMNS = {
  name: 'name',
  description: 'description',
  priceKopecks: 'price_kopecks',
  currency: 'currency',
  stock: 'stock',
  isActive: 'is_active',
} as const;

productsRouter.patch(
  '/:id',
  authenticate,
  requirePermission('products:manage'),
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const body = updateProduct.parse(req.body);

    const sets: string[] = [];
    const params: unknown[] = [];
    for (const key of Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]) {
      const value = body[key];
      if (value === undefined) continue;
      params.push(value);
      sets.push(`${COLUMNS[key]} = $${params.length}`);
    }
    params.push(id);
    const { rows } = await pool.query(
      `UPDATE products SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length} RETURNING *`,
      params,
    );
    if (!rows[0]) throw new HttpError(404, 'product_not_found', 'Товар не найден');
    res.json(toProduct(rows[0]));
  }),
);

/**
 * «Удаление» — скрытие товара из каталога (is_active = false): товар может входить в старые заказы.
 * Из корзин покупателей он при этом не удаляется, но оформить его уже нельзя.
 */
productsRouter.delete(
  '/:id',
  authenticate,
  requirePermission('products:manage'),
  asyncHandler(async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { rowCount } = await pool.query(
      'UPDATE products SET is_active = FALSE, updated_at = now() WHERE id = $1',
      [id],
    );
    if (!rowCount) throw new HttpError(404, 'product_not_found', 'Товар не найден');
    res.status(204).end();
  }),
);
