import { Router } from 'express';
import { pool } from '../db';
import { ApiError, asyncHandler } from '../errors';
import { authenticate, requireRole } from '../middleware/auth';
import { ProductRow } from '../types';
import { asCurrency, asId, asInt, asString } from '../validate';

export const productsRouter = Router();

productsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const { rows } = await pool.query<ProductRow>(
      'SELECT * FROM products ORDER BY id'
    );
    res.json({ products: rows });
  })
);

productsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = asId(req.params.id);
    const { rows } = await pool.query<ProductRow>(
      'SELECT * FROM products WHERE id = $1',
      [id]
    );
    if (!rows[0]) {
      throw new ApiError(404, 'Товар не найден');
    }
    res.json(rows[0]);
  })
);

productsRouter.post(
  '/',
  authenticate,
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    const name = asString(req.body?.name, 'name');
    const description =
      typeof req.body?.description === 'string' ? req.body.description : '';
    const priceKopecks = asInt(req.body?.price_kopecks, 'price_kopecks', 0);
    const currency =
      req.body?.currency === undefined ? 'RUB' : asCurrency(req.body.currency);
    const stock = asInt(req.body?.stock, 'stock', 0);
    const { rows } = await pool.query<ProductRow>(
      `INSERT INTO products (name, description, price_kopecks, currency, stock)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [name, description, priceKopecks, currency, stock]
    );
    res.status(201).json(rows[0]);
  })
);

productsRouter.patch(
  '/:id',
  authenticate,
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    const id = asId(req.params.id);
    const fields: string[] = [];
    const values: unknown[] = [];

    if (req.body?.name !== undefined) {
      values.push(asString(req.body.name, 'name'));
      fields.push(`name = $${values.length}`);
    }
    if (req.body?.description !== undefined) {
      if (typeof req.body.description !== 'string') {
        throw new ApiError(400, 'Поле description должно быть строкой');
      }
      values.push(req.body.description);
      fields.push(`description = $${values.length}`);
    }
    if (req.body?.price_kopecks !== undefined) {
      values.push(asInt(req.body.price_kopecks, 'price_kopecks', 0));
      fields.push(`price_kopecks = $${values.length}`);
    }
    if (req.body?.currency !== undefined) {
      values.push(asCurrency(req.body.currency));
      fields.push(`currency = $${values.length}`);
    }
    if (req.body?.stock !== undefined) {
      values.push(asInt(req.body.stock, 'stock', 0));
      fields.push(`stock = $${values.length}`);
    }
    if (fields.length === 0) {
      throw new ApiError(400, 'Не передано ни одного поля для обновления');
    }

    values.push(id);
    const { rows } = await pool.query<ProductRow>(
      `UPDATE products SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
      values
    );
    if (!rows[0]) {
      throw new ApiError(404, 'Товар не найден');
    }
    res.json(rows[0]);
  })
);
