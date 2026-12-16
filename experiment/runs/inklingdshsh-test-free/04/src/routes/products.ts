import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { badRequest, notFound, HttpError } from '../errors.js';
import { SUPPORTED_CURRENCIES } from '../currencies.js';

export const productsRouter = Router();

function parseProductBody(body: any, partial = false) {
  const out: any = {};
  if (!partial || body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) throw badRequest('Укажите название товара');
    out.name = body.name.trim();
  }
  if (body.description !== undefined) {
    if (body.description !== null && typeof body.description !== 'string') throw badRequest('Описание должно быть строкой');
    out.description = body.description?.trim() || null;
  }
  if (!partial || body.price_kopecks !== undefined) {
    const price = Number(body.price_kopecks);
    if (!Number.isInteger(price) || price < 0) throw badRequest('price_kopecks должен быть целым числом >= 0');
    out.price_kopecks = price;
  }
  if (!partial || body.stock !== undefined) {
    const stock = Number(body.stock ?? 0);
    if (!Number.isInteger(stock) || stock < 0) throw badRequest('stock должен быть целым числом >= 0');
    out.stock = stock;
  }
  if (body.currency !== undefined) {
    const currency = String(body.currency).trim().toUpperCase();
    if (!SUPPORTED_CURRENCIES.includes(currency as any)) {
      throw badRequest('Неподдерживаемая валюта. Допустимы: RUB, USD, EUR');
    }
    out.currency = currency;
  }
  return out;
}

productsRouter.get('/', async (req, res, next) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const params: any[] = [];
    let where = '';
    if (search) {
      params.push(`%${search}%`);
      where = 'WHERE name ILIKE $1 COLLATE "ru-x-icu"';
    }
    const result = await pool.query(
      `SELECT id, name, description, price_kopecks, stock, currency, created_at FROM products ${where} ORDER BY id`,
      params,
    );
    res.json({ products: result.rows });
  } catch (err) {
    next(err);
  }
});

productsRouter.get('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('Некорректный id товара');
    const result = await pool.query(
      'SELECT id, name, description, price_kopecks, stock, currency, created_at FROM products WHERE id = $1',
      [id],
    );
    if (!result.rowCount) throw notFound('Товар не найден');
    res.json({ product: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

productsRouter.post('/', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const data = parseProductBody(req.body ?? {});
    const result = await pool.query(
      'INSERT INTO products (name, description, price_kopecks, stock, currency) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, description, price_kopecks, stock, currency, created_at',
      [data.name, data.description ?? null, data.price_kopecks, data.stock ?? 0, data.currency ?? 'RUB'],
    );
    res.status(201).json({ product: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

productsRouter.patch('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('Некорректный id товара');
    const data = parseProductBody(req.body ?? {}, true);
    if (!Object.keys(data).length) throw badRequest('Нет полей для обновления');

    const sets: string[] = [];
    const params: any[] = [];
    let i = 1;
    for (const [key, value] of Object.entries(data)) {
      sets.push(`${key} = $${i++}`);
      params.push(value);
    }
    sets.push('updated_at = now()');
    params.push(id);
    const result = await pool.query(
      `UPDATE products SET ${sets.join(', ')} WHERE id = $${i} RETURNING id, name, description, price_kopecks, stock, currency, created_at`,
      params,
    );
    if (!result.rowCount) throw notFound('Товар не найден');
    res.json({ product: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

productsRouter.delete('/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw badRequest('Некорректный id товара');
    const inOrders = await pool.query('SELECT 1 FROM order_items WHERE product_id = $1 LIMIT 1', [id]);
    if (inOrders.rowCount) {
      throw new HttpError(409, 'Товар нельзя удалить: есть связанные заказы');
    }
    const result = await pool.query('DELETE FROM products WHERE id = $1 RETURNING id', [id]);
    if (!result.rowCount) throw notFound('Товар не найден');
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});
